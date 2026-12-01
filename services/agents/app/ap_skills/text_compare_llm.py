"""One LLM call per invoice for every text comparison against the PO.

The PO is found by its number in code first. This call then compares the text fields that can be written
differently but mean the same thing (supplier name, supplier and ship-to addresses, payment terms) and
pairs the invoice lines with the PO lines (replacing the separate line-pairing call, so there is still one
LLM call per invoice).

Numbers, codes and dates (totals, tax, quantity, price, line amount, currency, PO/invoice numbers, dates)
stay in code, and the score is still computed in code from these answers. When the call fails or returns
nothing usable, the caller keeps the embedding / letter comparison.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

from app.ap_skills.line_pair_llm import _brief, parse_line_pairs
from app.ap_skills.types import ApContext, field_text, normalize_name

logger = logging.getLogger("orchestrator.ap.text_compare")

# Text fields compared by the LLM: key -> (invoice keys, PO keys).
TEXT_FIELDS: tuple[tuple[str, str, tuple[str, ...], tuple[str, ...]], ...] = (
    (
        "supplier_address",
        "Supplier Address",
        ("supplier_address", "Supplier Address", "Supplier_Address", "vendor_address", "Vendor Address"),
        ("supplier_address", "Supplier Address", "vendor_address", "Vendor Address"),
    ),
    (
        "ship_to_address",
        "Ship To Address",
        ("ship_to_address", "Ship To Address", "Ship_To_Address", "ship_to"),
        ("ship_to_address", "Ship To Address", "ship_to"),
    ),
    (
        "terms",
        "Payment Terms",
        ("terms", "payment_terms", "Terms", "Payment Terms"),
        ("terms", "Terms", "Payment Terms"),
    ),
)

_SYSTEM = """You compare an invoice with its purchase order (PO) after the PO was found by its number.

1. Text fields. For each field, decide whether the invoice value and the PO value mean the same thing.
   Ignore case, spacing, punctuation, line breaks, abbreviations (St/Street, Ltd/Limited, Inc/Incorporated)
   and OCR glitches such as missing or extra spaces ("APEXINDUSTRIAL COMPONENTSLTD" = "Apex Industrial
   Components"). For the supplier, the PO may list several names (a vendor code and a vendor name): say which
   one matches. Do not compare numbers or amounts; that is done elsewhere.
2. Lines. Pair invoice lines to PO lines. A part code and a product name are the same item when they refer
   to one product; units such as EA/Each/pcs are the same. Several invoice lines are one kit when the PO line
   lists those pieces. When a description is blank, pair a line from its quantity, price and amount.

Return JSON only:
{"fields":{"supplier":{"same":true,"confidence":0.95,"po_value":"<the PO name that matches>","reason":"..."},
 "<other field key>":{"same":false,"confidence":0.9,"reason":"..."}},
 "pairs":[{"invoice_index":0,"po_index":0}],"kits":[{"po_index":0,"invoice_indexes":[0,1]}]}
Answer only the field keys you were given. confidence is 0..1 for your same/different answer.
Use 0-based line indexes. Put a kit only in kits, not also in pairs. Leave pairs and kits empty when nothing
matches. Do not invent lines. Keep each reason under 15 words."""


def _field_inputs(invoice: dict[str, Any], po: dict[str, Any], po_vendor_names: list[str]) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    inv_vendor = field_text(invoice, "vendor", "supplier", "Vendor Name")
    if inv_vendor and po_vendor_names:
        fields["supplier"] = {"invoice": inv_vendor, "po": po_vendor_names}
    for key, _label, inv_keys, po_keys in TEXT_FIELDS:
        inv_value = field_text(invoice, *inv_keys)
        po_value = field_text(po, *po_keys)
        if inv_value and po_value:
            fields[key] = {"invoice": inv_value, "po": po_value}
    return fields


def parse_comparison(
    payload: Any,
    *,
    asked: dict[str, Any],
    invoice_count: int,
    po_count: int,
) -> Optional[dict[str, Any]]:
    """Validated {"fields": {key: verdict}, "line_pairs": parsed pairs or None}; None when nothing is usable."""
    if not isinstance(payload, dict):
        return None
    fields: dict[str, dict[str, Any]] = {}
    raw_fields = payload.get("fields") if isinstance(payload.get("fields"), dict) else {}
    for key, row in raw_fields.items():
        if key not in asked or not isinstance(row, dict) or not isinstance(row.get("same"), bool):
            continue
        try:
            confidence = float(row.get("confidence", 0.8))
        except (TypeError, ValueError):
            confidence = 0.8
        confidence = min(1.0, max(0.0, confidence))
        verdict: dict[str, Any] = {
            "same": row["same"],
            "confidence": confidence,
            "reason": str(row.get("reason") or "")[:200],
        }
        if key == "supplier":
            # Only a PO name that was really sent can be named as the match.
            candidates = asked["supplier"]["po"]
            chosen = str(row.get("po_value") or "").strip()
            by_norm = {normalize_name(name): name for name in candidates}
            verdict["po_value"] = by_norm.get(normalize_name(chosen), candidates[0])
        fields[key] = verdict
    line_pairs = parse_line_pairs(payload, invoice_count=invoice_count, po_count=po_count)
    if not fields and line_pairs is None:
        return None
    return {"fields": fields, "line_pairs": line_pairs}


def verdict_score(verdict: Optional[dict[str, Any]]) -> Optional[float]:
    """0..1 similarity from an LLM verdict: "same" is a full match (1.0, shown as 100%); "different" is at most 0.5.

    The model's confidence for "same" stays in the verdict (text_compare) but does not lower the shown score.
    """
    if not isinstance(verdict, dict) or not isinstance(verdict.get("same"), bool):
        return None
    if verdict["same"]:
        return 1.0
    confidence = float(verdict.get("confidence") or 0.0)
    return round(min(0.5, 1.0 - confidence), 4)


async def compare_with_llm(
    ctx: ApContext,
    invoice: dict[str, Any],
    po: dict[str, Any],
    *,
    po_vendor_names: list[str],
    invoice_lines: list[dict[str, Any]],
    po_lines: list[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """The one LLM call: text-field verdicts + line pairs. None when there is no LLM, nothing to ask, or it fails."""
    if ctx.llm is None:
        return None
    asked = _field_inputs(invoice, po, po_vendor_names)
    lines_asked = bool(invoice_lines and po_lines)
    if not asked and not lines_asked:
        return None
    user = json.dumps(
        {
            "fields": asked,
            "invoice_lines": [_brief(i, line) for i, line in enumerate(invoice_lines)] if lines_asked else [],
            "po_lines": [_brief(i, line) for i, line in enumerate(po_lines)] if lines_asked else [],
        },
        ensure_ascii=False,
    )
    try:
        from app.catalog.tenant_llm import chat_completion_with_fallbacks, job_fallback_chain

        result = await chat_completion_with_fallbacks(
            ctx.llm,
            [
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": user[:16000]},
            ],
            primary=ctx.llm_overrides or {},
            fallbacks=job_fallback_chain(ctx.document_job) or (
                [ctx.llm_fallback_overrides]
                if isinstance(ctx.llm_fallback_overrides, dict)
                else list(ctx.llm_fallback_overrides or [])
            ),
        )
        content = (result or {}).get("content") or ""
        start = content.find("{")
        end = content.rfind("}")
        if start < 0 or end <= start:
            return None
        return parse_comparison(
            json.loads(content[start : end + 1]),
            asked=asked,
            invoice_count=len(invoice_lines) if lines_asked else 0,
            po_count=len(po_lines) if lines_asked else 0,
        )
    except Exception as exc:  # noqa: BLE001 - the caller keeps the embedding / letter comparison
        logger.warning("ap_text_compare_llm_failed", extra={"error_type": type(exc).__name__})
        return None
