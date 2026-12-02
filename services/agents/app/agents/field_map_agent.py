"""Field Map Agent (intent=field_map): pairs source columns with target form fields.

Used by the field-mapping screens (AP onboarding ERP template upload, Folders
master-form upload, workflow Data Integration). The .NET API posts the request
to /chat with intent=field_map and the body in payload.form_payload:

    {"excelSheets":   [{"sheetName": str, "columns": [str, ...]}, ...],
     "headerFields":  [{"name": str, "dataType": str}, ...],
     "lineItemFields": [{"name": str, "dataType": str}, ...]}

The answer (field_map_result) keeps the shape the screens already read:

    {"headerFields":   [{"masterField", "excelField", "dataType", "matchedBy"}],
     "lineItemFields": [...]}

Two steps, so the slow part only runs when it is needed:
  1. Name match, no model call: same name once case, spaces and punctuation
     are ignored, or the same words after common abbreviations are expanded
     ("Inv No" = "Invoice Number", "Qty" = "Quantity").
  2. One model call for whatever is still unmatched, all fields at once.
     Its answer is checked: a name that was not sent, or a column or field
     used twice, is dropped. If the model fails, the name matches are still
     returned (ai_error says why) instead of failing the whole request.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from app.llm.adapter import LLMAdapterError

logger = logging.getLogger("orchestrator.agents.field_map")

# Words that mean the same thing in column headers. Each word maps to one
# canonical form; plurals are folded separately.
_SYNONYMS: dict[str, str] = {
    "no": "number",
    "num": "number",
    "nbr": "number",
    "nr": "number",
    "#": "number",
    "inv": "invoice",
    "qty": "quantity",
    "amt": "amount",
    "dt": "date",
    "desc": "description",
    "descr": "description",
    "vendor": "supplier",
    "uom": "unit",
    "po": "purchaseorder",
    "addr": "address",
    "ref": "reference",
    "acct": "account",
    "gl": "generalledger",
    "tel": "phone",
    "mob": "mobile",
}
_PHRASES: tuple[tuple[str, str], ...] = (
    ("purchase order", "purchaseorder"),
    ("general ledger", "generalledger"),
    ("g/l", "generalledger"),
)
_FILLER = {"of", "the", "a", "an"}


def _normalize(value: Any) -> str:
    """Lower case with every non letter/digit removed: 'Invoice_No.' -> 'invoiceno'."""
    return re.sub(r"[^0-9a-z]", "", str(value or "").lower())


def _tokens(value: Any) -> frozenset[str]:
    """Word set after phrase/abbreviation folding: 'Inv. No' -> {'invoice', 'number'}."""
    # Split camelCase / PascalCase ("invoiceNo") before lower-casing.
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", str(value or "")).lower()
    for phrase, canonical in _PHRASES:
        text = text.replace(phrase, f" {canonical} ")
    text = text.replace("#", " # ")
    words = re.findall(r"#|[a-z0-9]+", text)
    out: set[str] = set()
    for word in words:
        if word in _FILLER:
            continue
        word = _SYNONYMS.get(word, word)
        if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
            word = word[:-1]
        out.add(word)
    return frozenset(out)


def _clean_fields(raw: Any) -> list[dict[str, str]]:
    fields: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        fields.append({"name": name, "dataType": str(item.get("dataType") or "SHORT_TEXT").strip() or "SHORT_TEXT"})
    return fields


def _unique_names(values: Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for value in values or []:
        name = str(value or "").strip()
        if name and name not in seen:
            seen.add(name)
            out.append(name)
    return out


def _clean_sheets(raw_sheets: Any) -> list[list[str]]:
    """Column names per sheet (each sheet's names once, in order); empty sheets dropped."""
    sheets: list[list[str]] = []
    for sheet in raw_sheets if isinstance(raw_sheets, list) else []:
        if isinstance(sheet, dict):
            columns = _unique_names(sheet.get("columns"))
            if columns:
                sheets.append(columns)
    return sheets


def parse_request(
    payload: Any,
) -> tuple[list[str], list[str], list[dict[str, str]], list[dict[str, str]]]:
    """Returns (header columns, line-item columns, header fields, line-item fields).

    With two or more sheets and both kinds of fields (the AP template: a header
    sheet, then a line-item sheet) header fields take columns from the first
    sheet and line items from the others, like the screen's own matching.
    Otherwise every column is open to every field.
    """
    if not isinstance(payload, dict):
        raise ValueError("field_map needs payload.form_payload with excelSheets and headerFields / lineItemFields.")
    sheets = _clean_sheets(payload.get("excelSheets") or payload.get("excel_sheets"))
    header = _clean_fields(payload.get("headerFields") or payload.get("header_fields"))
    lines = _clean_fields(payload.get("lineItemFields") or payload.get("line_item_fields"))
    if not sheets:
        raise ValueError("excelSheets has no columns to map.")
    if not header and not lines:
        raise ValueError("At least one of headerFields or lineItemFields is required.")
    all_columns = _unique_names(c for sheet in sheets for c in sheet)
    if len(sheets) >= 2 and header and lines:
        return sheets[0], _unique_names(c for sheet in sheets[1:] for c in sheet), header, lines
    return all_columns, all_columns, header, lines


def _unique_match(field_name: str, columns: list[str], used: set[str], key) -> Optional[str]:
    target = key(field_name)
    if not target:
        return None
    hits = [c for c in columns if c not in used and key(c) == target]
    return hits[0] if len(hits) == 1 else None


def name_match(fields: list[dict[str, str]], columns: list[str]) -> list[dict[str, str]]:
    """Step 1: pairs found by name alone. Each column and each field is used once.

    Exact (normalized) names are paired first for every field, then word-set
    matches, so a looser match can never take a column an exact one needs.
    A name that fits more than one free column is left for the model.
    """
    used: set[str] = set()
    pairs: dict[str, str] = {}
    for key in (_normalize, _tokens):
        for field in fields:
            if field["name"] in pairs:
                continue
            column = _unique_match(field["name"], columns, used, key)
            if column is not None:
                pairs[field["name"]] = column
                used.add(column)
    return [
        {"masterField": f["name"], "excelField": pairs[f["name"]], "dataType": f["dataType"], "matchedBy": "name"}
        for f in fields
        if f["name"] in pairs
    ]


FIELD_MAP_SYSTEM_PROMPT = """You match spreadsheet/form column names to target form fields.

Rules:
- headerFields take columns from headerColumns; lineItemFields take columns
  from lineItemColumns.
- Pair a target field with a column only when they clearly mean the same data
  (e.g. "Bill Date" -> "Invoice Date", "Supplier" -> "Vendor Name").
- Use each column at most once and each target field at most once.
- Consider the field's dataType: a DATE field needs a date-like column, a
  NUMBER / CURRENCY field needs an amount-like or count-like column.
- Leave a field out when no column fits. Do not guess.
- Copy names exactly as given, character for character.

Reply with JSON only, no prose:
{"headerFields": [{"masterField": "<target>", "excelField": "<column>"}],
 "lineItemFields": [{"masterField": "<target>", "excelField": "<column>"}]}"""


def build_user_prompt(
    header_columns: list[str],
    header: list[dict[str, str]],
    line_columns: list[str],
    lines: list[dict[str, str]],
) -> str:
    body: dict[str, Any] = {}
    if header:
        body["headerFields"] = [{"name": f["name"], "dataType": f["dataType"]} for f in header]
        body["headerColumns"] = header_columns
    if lines:
        body["lineItemFields"] = [{"name": f["name"], "dataType": f["dataType"]} for f in lines]
        body["lineItemColumns"] = line_columns
    return "Match these. Only the fields listed still need a column.\n" + json.dumps(body, ensure_ascii=False)


def parse_llm_json(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("model reply has no JSON object")
    data = json.loads(text[start : end + 1])
    if not isinstance(data, dict):
        raise ValueError("model reply is not a JSON object")
    return data


def accept_llm_pairs(
    raw_pairs: Any,
    fields: list[dict[str, str]],
    columns: list[str],
) -> list[dict[str, str]]:
    """Step 2 check: keep only pairs whose names were sent, one use each."""
    by_field = {f["name"].casefold(): f for f in fields}
    by_column = {c.casefold(): c for c in columns}
    used_fields: set[str] = set()
    used_columns: set[str] = set()
    out: list[dict[str, str]] = []
    for item in raw_pairs if isinstance(raw_pairs, list) else []:
        if not isinstance(item, dict):
            continue
        field = by_field.get(str(item.get("masterField") or "").strip().casefold())
        column = by_column.get(str(item.get("excelField") or "").strip().casefold())
        if field is None or column is None:
            continue
        if field["name"] in used_fields or column in used_columns:
            continue
        used_fields.add(field["name"])
        used_columns.add(column)
        out.append({"masterField": field["name"], "excelField": column, "dataType": field["dataType"], "matchedBy": "ai"})
    return out


def _ordered(fields: list[dict[str, str]], pairs: list[dict[str, str]]) -> list[dict[str, str]]:
    """Pairs in the order the fields were sent."""
    by_name = {p["masterField"]: p for p in pairs}
    return [by_name[f["name"]] for f in fields if f["name"] in by_name]


class FieldMapAgent:
    def __init__(self, llm_adapter: Any):
        self._llm = llm_adapter

    async def map_fields(
        self,
        payload: Any,
        *,
        llm_overrides: Optional[dict] = None,
        fallback_chain: Optional[list[dict]] = None,
    ) -> tuple[dict[str, Any], Optional[dict]]:
        """Returns (field_map_result, token usage or None)."""
        header_columns, line_columns, header, lines = parse_request(payload)

        header_pairs = name_match(header, header_columns)
        line_pairs = name_match(lines, line_columns)

        header_left = [f for f in header if f["name"] not in {p["masterField"] for p in header_pairs}]
        line_left = [f for f in lines if f["name"] not in {p["masterField"] for p in line_pairs}]
        # Header and line items each use a column once; the model only sees
        # the columns each group still has free.
        cols_free_header = [c for c in header_columns if c not in {p["excelField"] for p in header_pairs}]
        cols_free_lines = [c for c in line_columns if c not in {p["excelField"] for p in line_pairs}]
        if not cols_free_header:
            header_left = []
        if not cols_free_lines:
            line_left = []

        usage: Optional[dict] = None
        ai_error: Optional[str] = None
        ai_called = False
        if header_left or line_left:
            ai_called = True
            try:
                reply, usage = await self._ask_model(
                    build_user_prompt(cols_free_header, header_left, cols_free_lines, line_left),
                    llm_overrides=llm_overrides,
                    fallback_chain=fallback_chain,
                )
                header_pairs += accept_llm_pairs(reply.get("headerFields"), header_left, cols_free_header)
                line_pairs += accept_llm_pairs(reply.get("lineItemFields"), line_left, cols_free_lines)
            except (LLMAdapterError, ValueError, json.JSONDecodeError) as exc:
                ai_error = f"AI matching failed: {type(exc).__name__}"
                logger.warning("field_map_ai_failed", extra={"error_type": type(exc).__name__})

        result: dict[str, Any] = {
            "headerFields": _ordered(header, header_pairs),
            "lineItemFields": _ordered(lines, line_pairs),
            "aiCalled": ai_called,
        }
        if ai_error:
            result["aiError"] = ai_error
        return result, usage

    async def _ask_model(
        self,
        user_prompt: str,
        *,
        llm_overrides: Optional[dict],
        fallback_chain: Optional[list[dict]],
    ) -> tuple[dict[str, Any], Optional[dict]]:
        messages = [
            {"role": "system", "content": FIELD_MAP_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ]
        candidates: list[dict] = [dict(llm_overrides or {})]
        for extra in fallback_chain or []:
            if extra and extra not in candidates:
                candidates.append(dict(extra))
        last_exc: Optional[Exception] = None
        for overrides in candidates:
            try:
                out = await self._llm.chat_completion(messages, **overrides)
                return parse_llm_json(out.get("content") or ""), out.get("usage")
            except (LLMAdapterError, ValueError, json.JSONDecodeError) as exc:
                last_exc = exc
                logger.warning(
                    "field_map_model_attempt_failed",
                    extra={"model": overrides.get("model"), "error_type": type(exc).__name__},
                )
        assert last_exc is not None
        raise last_exc

    async def handle(
        self,
        *,
        session_id: str,
        message: str,
        history: list[dict[str, str]],
        document_job: Optional[dict[str, Any]] = None,
        **_: Any,
    ) -> dict:
        job = document_job or {}
        result, usage = await self.map_fields(
            job.get("mapping"),
            llm_overrides=job.get("llm_overrides"),
            fallback_chain=job.get("llm_fallback_chain"),
        )
        found = len(result["headerFields"]) + len(result["lineItemFields"])
        return {
            "session_id": session_id,
            "reply": f"Mapped {found} field{'s' if found != 1 else ''}.",
            "field_map_result": result,
            "usage": usage,
        }
