"""Compose a grounded answer from structured records.

Numbers come from code (`computed`). The model only words the answer, guided
by the `chatbot` skill pack's grounding and not-found rules. Without a model
the deterministic text below is used, so the answer is always correct.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional, Sequence

from app.agent_skills.loader import get_skill
from app.chatbot.search_plan import search_llm_enabled
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot.answer")

_MAX_LISTED = 15


def _money(value: Any) -> str:
    return f"${value:,.2f}" if isinstance(value, (int, float)) else ""


def record_line(rec: dict[str, Any]) -> str:
    parts = [rec.get("number") or "", rec.get("vendor") or "", _money(rec.get("amount"))]
    if rec.get("due_date"):
        parts.append(f"due {rec['due_date']}")
    if rec.get("status"):
        parts.append(str(rec["status"]))
    return " · ".join(p for p in parts if p) or str(rec.get("form") or "Record")


def _plural(n: int, one: str, many: str) -> str:
    return one if n == 1 else many


def fallback_text(
    data: dict[str, Any], aggregate: str, ops: set[str], terms: Sequence[str] = ()
) -> str:
    computed = data.get("computed") or {}
    count = int(computed.get("count") or 0)
    forms = ", ".join(data.get("forms") or []) or "your workflow forms"
    if terms and not ops & {"any", "in_days", "within_days", "overdue"}:
        if count == 0:
            return (
                f'I could not find a record matching "{terms[0]}" in {forms}. '
                "Try the vendor name, an invoice number or a request number."
            )
        return f'{count} {_plural(count, "record matches", "records match")} "{terms[0]}" in {forms}.'
    exact = computed.get("due_exactly_in_days")
    window = computed.get("due_within_days")
    if "in_days" in ops and exact:
        days = exact["days"]
        text = (
            f"{exact['count']} {_plural(exact['count'], 'item is', 'items are')} due exactly in {days} days"
            f" ({window['count']} within the next {days} days)."
        )
    elif "within_days" in ops and window:
        days = window["days"]
        text = f"{count} {_plural(count, 'item is', 'items are')} due within the next {days} days."
    elif "any" in ops:
        text = (
            f"{count} {_plural(count, 'item has', 'items have')} a due date: "
            f"{computed.get('overdue', 0)} overdue and {computed.get('not_yet_due', 0)} not yet due."
        )
    elif "overdue" in ops:
        text = f"{count} {_plural(count, 'item is', 'items are')} overdue."
    else:
        text = f"{count} {_plural(count, 'item matches', 'items match')}."
    if aggregate == "sum" and computed.get("total_amount") is not None:
        text += f" Total amount: {_money(computed['total_amount'])}."
    text += f" Checked {data.get('with_due_date', 0)} records with a due date in {forms}." if (
        ops & {"any", "in_days", "within_days", "overdue"}
    ) else f" Checked {data.get('scanned', 0)} records in {forms}."
    if data.get("capped"):
        text += " Only the most recent records per form were checked."
    if count == 0:
        text += " Try a wider date range or ask what workflows and forms are available."
    return text


async def compose_records_answer(
    llm: LLMAdapter,
    *,
    question: str,
    data: dict[str, Any],
    aggregate: str,
    ops: set[str],
    terms: Sequence[str] = (),
) -> tuple[str, Optional[dict]]:
    fallback = fallback_text(data, aggregate, ops, terms)
    if not search_llm_enabled():
        return fallback, None
    try:
        system = get_skill("chatbot").system_prompt
    except Exception:
        return fallback, None
    payload = {
        "question": question,
        "computed": data.get("computed"),
        "scanned": data.get("scanned"),
        "forms": data.get("forms"),
        "capped": data.get("capped"),
        "records": (data.get("records") or [])[:_MAX_LISTED],
    }
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": system + "\n\nWrite the answer now as plain text."},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_records_answer_failed")
        return fallback, None
    text = str(result.get("content") or "").strip()
    if not text or text.startswith("{") or len(text) > 1500:
        return fallback, None
    return text, result.get("usage") if isinstance(result.get("usage"), dict) else None


def record_item(rec: dict[str, Any]) -> dict[str, str]:
    """Web bullets are {label, value} pairs."""
    label = str(rec.get("number") or rec.get("form") or "Record")
    parts = [rec.get("vendor") or "", _money(rec.get("amount"))]
    if rec.get("due_date"):
        parts.append(f"due {rec['due_date']}")
    return {"label": label, "value": " · ".join(p for p in parts if p) or "-"}


def suggestion_block(items: list[str]) -> list[dict[str, Any]]:
    items = [i for i in dict.fromkeys(items) if i][:3]
    return [{"type": "suggestions", "items": items}] if items else []


def record_card(rec: dict[str, Any]) -> dict[str, Any]:
    """Same card the search results use, so a click opens the workflow request (or form entry)."""
    link = {k: v for k, v in (rec.get("link") or {}).items() if v}
    opens_request = bool(link.get("workflowId") and link.get("instanceId"))
    if opens_request:
        # The web app treats any card with a formId as a form entry; keep only request ids.
        link = {k: link[k] for k in ("workflowId", "instanceId", "requestNo") if link.get(k)}
    item = record_item(rec)
    return {
        "title": item["label"],
        "subtitle": rec.get("form") or "",
        "description": item["value"],
        "type": "ticket" if opens_request else ("form" if link.get("formId") else "record"),
        "id": link or None,
    }


def record_suggestions(data: dict[str, Any], ops: set[str], question: str = "") -> list[str]:
    out: list[str] = []
    if not ops & {"overdue", "any"}:
        out.append("Which invoices are overdue?")
    records = data.get("records") or []
    if records and records[0].get("vendor"):
        out.append(f"Show everything from {records[0]['vendor']}")
    out.append("What is the total amount due in the next 30 days?")
    asked = question.strip().casefold()
    return [s for s in out if s.casefold() != asked]


def answer_blocks(
    text: str, data: dict[str, Any], ops: Optional[set[str]] = None, question: str = ""
) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [{"type": "paragraph", "text": text}]
    records = (data.get("records") or [])[:_MAX_LISTED]
    if records:
        blocks.append({"type": "cards", "items": [record_card(r) for r in records]})
    blocks.extend(suggestion_block(record_suggestions(data, ops or set(), question)))
    return blocks


def documents_fallback_text(docs: list[dict[str, Any]]) -> str:
    readable = [d for d in docs if d.get("has_text")]
    if not readable:
        return (
            "I found the document but it has no stored text yet, so I cannot read it. "
            "It may still be processing, or it may be an image without OCR."
        )
    names = ", ".join(d["name"] for d in readable)
    return f"I found {names}. Ask me a specific question about it and I will answer from its text."


async def compose_document_answer(
    llm: LLMAdapter, *, question: str, docs: list[dict[str, Any]]
) -> tuple[str, Optional[dict]]:
    fallback = documents_fallback_text(docs)
    readable = [d for d in docs if d.get("has_text")]
    if not readable or not search_llm_enabled():
        return fallback, None
    try:
        system = get_skill("chatbot").system_prompt
    except Exception:
        return fallback, None
    payload = {
        "question": question,
        "documents": [
            {"name": d["name"], "text": d["text"], "truncated": d["truncated"], "has_text": d["has_text"]}
            for d in docs
        ],
    }
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": system + "\n\nWrite the answer now as plain text."},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_document_answer_failed")
        return fallback, None
    text = str(result.get("content") or "").strip()
    if not text or text.startswith("{") or len(text) > 2500:
        return fallback, None
    return text, result.get("usage") if isinstance(result.get("usage"), dict) else None


def document_blocks(text: str, docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [{"type": "paragraph", "text": text}]
    names = [d["name"] for d in docs if d.get("name")]
    if names:
        blocks.append(
            {"type": "bullets", "title": "Sources", "items": [{"label": "Document", "value": n} for n in names]}
        )
    blocks.extend(suggestion_block(["Summarise it in 3 bullet points", "Which other documents mention this?"]))
    return blocks
