"""Compose a grounded answer from structured records.

Numbers come from code (`computed`). The model only words the answer, guided
by the `chatbot` skill pack's grounding and not-found rules. Without a model
the deterministic text below is used, so the answer is always correct.
"""
from __future__ import annotations

import json
import re
import logging
from typing import Any, Optional, Sequence

from app.agent_skills.loader import get_skill
from app.chatbot.search_plan import _parse_json_object, search_llm_enabled
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot.answer")

_MAX_LISTED = 15
_SHOWN = 5  # rows shown in the chat; the rest go behind a View all link
_ANSWER_FORMAT = (
    '\n\nAnswer now. Reply as JSON only: {"answer": "<your reply>", '
    '"follow_ups": ["<short next question>", ...]} with 0-3 follow_ups.'
)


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
    data: dict[str, Any],
    aggregate: str,
    ops: set[str],
    terms: Sequence[str] = (),
    statuses: Sequence[str] = (),
    workflows: Sequence[str] = (),
) -> str:
    computed = data.get("computed") or {}
    count = int(computed.get("count") or 0)
    if workflows:
        names = ", ".join(data.get("forms") or []) or workflows[0]
        if count == 0 and not computed.get("by_workflow"):
            return f"I couldn't find a workflow matching \u201c{workflows[0]}\u201d. Ask me what workflows are available."
        if statuses and count == 0:
            have = ", ".join(f"{k} ({v})" for k, v in (computed.get("status_breakdown") or {}).items())
            return f"None with that status in {names}." + (f" Statuses I can see: {have}." if have else "")
        text = f"There {_plural(count, 'is', 'are')} {count} {_plural(count, 'request', 'requests')} in {names}."
        breakdown = computed.get("status_breakdown") or {}
        if count and breakdown and len(breakdown) > 1:
            text += " " + ", ".join(f"{n} {k}" for k, n in list(breakdown.items())[:4]) + "."
        return text
    breakdown = computed.get("status_breakdown") or {}
    if statuses and count == 0 and not breakdown:
        return "I couldn't find anything that matches that. Try the name, a number, or ask what's in a folder."
    if statuses and count == 0 and breakdown:
        have = ", ".join(f"{name} ({n})" for name, n in breakdown.items())
        return (
            f'I don\'t see any with the status "{statuses[0]}". '
            f"The statuses I can see are: {have}. Want me to filter by one of those?"
        )
    forms = ", ".join(data.get("forms") or []) or "your workflow forms"
    if terms and not ops & {"any", "in_days", "within_days", "overdue"}:
        if count == 0:
            return (
                f'I couldn\'t find anything matching "{terms[0]}". '
                "Try a name, a number or a request number, or ask me what's available."
            )
        return f'I found {count} {_plural(count, "match", "matches")} for "{terms[0]}".'
    exact = computed.get("due_exactly_in_days")
    window = computed.get("due_within_days")
    if "in_days" in ops and exact:
        days = exact["days"]
        text = (
            f"{exact['count']} {_plural(exact['count'], 'invoice is', 'invoices are')} due exactly {days} days from now"
            f", and {window['count']} in the next {days} days overall."
        )
    elif "within_days" in ops and window:
        days = window["days"]
        text = (
            f"Nothing is due in the next {days} days." if count == 0
            else f"{count} {_plural(count, 'item is', 'items are')} due in the next {days} days."
        )
    elif "any" in ops:
        text = (
            f"{count} {_plural(count, 'item has', 'items have')} a due date. "
            f"{computed.get('overdue', 0)} {_plural(computed.get('overdue', 0), 'is', 'are')} overdue "
            f"and {computed.get('not_yet_due', 0)} not due yet."
        )
    elif "overdue" in ops:
        text = "Nothing is overdue." if count == 0 else f"{count} {_plural(count, 'item is', 'items are')} overdue."
    else:
        text = f"{count} {_plural(count, 'item matches', 'items match')}."
    if aggregate == "sum" and computed.get("total_amount") is not None:
        text += f" Total amount: {_money(computed['total_amount'])}."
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
    statuses: Sequence[str] = (),
    workflows: Sequence[str] = (),
) -> tuple[str, Optional[dict], list[str]]:
    fallback = fallback_text(data, aggregate, ops, terms, statuses, workflows)
    if not search_llm_enabled():
        return fallback, None, []
    try:
        system = get_skill("chatbot").system_prompt
    except Exception:
        return fallback, None, []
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
                {"role": "system", "content": system + _ANSWER_FORMAT},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_records_answer_failed")
        return fallback, None, []
    text, ups = _split_reply(str(result.get("content") or ""))
    if not text or len(text) > 1500:
        return fallback, None, []
    return text, (result.get("usage") if isinstance(result.get("usage"), dict) else None), ups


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
    if link.get("itemId") and not link.get("workflowId"):
        item = record_item(rec)
        return {
            "title": rec.get("number") or item["label"],
            "subtitle": rec.get("form") or "",
            "description": " · ".join(
                f"{k}: {v}"
                for k, v in list(
                    (k, v) for k, v in (rec.get("details") or {}).items() if "file" not in k.lower()
                )[:3]
            ),
            "type": "document",
            "id": link,
        }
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


def result_row(rec: dict[str, Any]) -> dict[str, Any]:
    """One compact line: a title and a short subtitle."""
    card = record_card(rec)
    link = rec.get("link") or {}
    if link.get("itemId") and not link.get("workflowId"):
        details = rec.get("details") or {}
        extra = rec.get("status") or next(
            (v for k, v in details.items() if "type" in k.lower() and "file" not in k.lower()), ""
        )
        subtitle = " · ".join(p for p in (rec.get("form") or "", str(extra)) if p)
    elif rec.get("workflow"):
        # What a person recognises a request by: what it is, where it is, who it is for.
        details = rec.get("details") or {}
        parts = [details.get("Title"), rec.get("status") or details.get("Stage"), rec.get("vendor")]
        if len([p for p in parts if p]) < 3 and rec.get("amount"):
            parts.append(_money(rec.get("amount")))
        subtitle = " · ".join(str(p) for p in parts if p)
    else:
        parts = [rec.get("vendor") or "", _money(rec.get("amount"))]
        if rec.get("due_date"):
            parts.append(f"due {rec['due_date']}")
        subtitle = " · ".join(p for p in parts if p)
    return {"title": card["title"], "subtitle": subtitle, "type": card["type"], "id": card["id"]}


def result_list_block(records: list[dict[str, Any]], total: int, can_view_all: bool) -> list[dict[str, Any]]:
    if not records:
        return []
    shown = records[:_SHOWN]
    return [
        {
            "type": "result_list",
            "items": [result_row(r) for r in shown],
            "total": max(total, len(shown)),
            "viewAll": bool(can_view_all and total > len(shown)),
        }
    ]


def browse_action(
    records: list[dict[str, Any]], filters: Sequence[Any] = ()
) -> Optional[dict[str, Any]]:
    """A 'View all' link into the platform's own filtered folder view (documents in one repository)."""
    repos = {str((r.get("link") or {}).get("repositoryId") or "") for r in records if (r.get("link") or {}).get("itemId")}
    repos.discard("")
    if len(repos) != 1:
        return None
    filter_by: dict[str, str] = {}
    search = ""
    for f in filters:
        if f.field == "text" and f.value:
            search = f.value
        if f.field == "status" and f.value:
            label = str(records[0].get("status_label") or "")
            if label:
                filter_by[label.lower().replace(" ", "_")] = str(records[0].get("status") or f.value)
    browse: dict[str, Any] = {"repositoryId": repos.pop(), "filterBy": filter_by, "itemsPerPage": 100}
    if search:
        browse["contentSearchValue"] = search
    return {"browse_request": browse}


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
    text: str,
    data: dict[str, Any],
    ops: Optional[set[str]] = None,
    question: str = "",
    follow_ups: Optional[list[str]] = None,
) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [{"type": "paragraph", "text": text}]
    records = (data.get("records") or [])[:_MAX_LISTED]
    total = int((data.get("computed") or {}).get("count") or len(records))
    blocks.extend(result_list_block(data.get("records") or [], total, browse_action(data.get("records") or []) is not None))
    asked = question.strip().casefold()
    ups = [u for u in (follow_ups or []) if u.casefold() != asked]
    invoice_like = any(
        r.get("due_date") and not (r.get("link") or {}).get("itemId") for r in (data.get("records") or [])
    )
    if not ups and invoice_like:
        ups = record_suggestions(data, ops or set(), question)
    blocks.extend(suggestion_block(ups))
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
                {"role": "system", "content": system + _ANSWER_FORMAT},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_document_answer_failed")
        return fallback, None
    text, _ups = _split_reply(str(result.get("content") or ""))
    if not text or len(text) > 2500:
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


def _split_reply(raw: str) -> tuple[str, list[str]]:
    """Model reply -> (answer, follow_ups). Plain text is accepted as the answer."""
    text = (raw or "").strip()
    if not text:
        return "", []
    data = _parse_json_object(text) if text.startswith(("{", "`")) or '"answer"' in text else None
    if isinstance(data, dict) and data.get("answer"):
        ups = [str(u).strip() for u in (data.get("follow_ups") or []) if str(u).strip()]
        return str(data["answer"]).strip(), ups[:3]
    return ("" if text.startswith("{") else text), []


def casual_ask_fallback(records: list[dict[str, Any]], docs: list[dict[str, Any]], terms: str) -> str:
    if records:
        first = records[0]
        who = first.get("vendor") or terms
        extra = f" (and {len(records) - 1} more)" if len(records) > 1 else ""
        bits = [first.get("number") or "a record", _money(first.get("amount"))]
        text = f"Yes, I found {' for '.join(b for b in bits if b)} from {who}{extra}."
        if first.get("due_date"):
            text += f" It's due {first['due_date']}."
        if any(d.get("has_text") for d in docs):
            text += " I also found the document itself, so ask me about anything in it."
        return text
    fielded = next((d for d in docs if d.get("metadata")), None)
    if fielded:
        sample = ", ".join(f"{k}: {v}" for k, v in list(fielded["metadata"].items())[:4])
        return f"I found {fielded['name']}. Its details include {sample}. Ask me about any of them."
    if any(d.get("has_text") for d in docs):
        return "I found the document. Ask me what you'd like to know from its text."
    if docs:
        return "I found the document, but it doesn't have any readable text stored yet."
    return (
        f'I couldn\'t find anything for "{terms}". Try a name, a number or a request number, '
        "or ask me what's in a folder."
    )


async def compose_ask_answer(
    llm: LLMAdapter,
    *,
    question: str,
    records: list[dict[str, Any]],
    docs: list[dict[str, Any]],
    terms: str,
) -> tuple[str, list[str], Optional[dict]]:
    """One answer from both structured records and document passages."""
    fallback = casual_ask_fallback(records, docs, terms)
    if not search_llm_enabled() or not (
        records or any(d.get("has_text") or d.get("metadata") for d in docs)
    ):
        return fallback, [], None
    try:
        system = get_skill("chatbot").system_prompt
    except Exception:
        return fallback, [], None
    payload = {
        "question": question,
        "records": records[:8],
        "documents": [
            {
                "name": d["name"],
                "fields": d.get("metadata") or {},
                "passages": d["text"],
                "has_text": d["has_text"],
            }
            for d in docs
        ],
    }
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": system + _ANSWER_FORMAT},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_ask_answer_failed")
        return fallback, [], None
    answer, ups = _split_reply(str(result.get("content") or ""))
    if not answer or len(answer) > 2500:
        return fallback, [], None
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    return answer, ups, usage


def ask_blocks(
    text: str,
    records: list[dict[str, Any]],
    docs: list[dict[str, Any]],
    follow_ups: list[str],
    question: str,
    total: int = 0,
) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [{"type": "paragraph", "text": text}]
    blocks.extend(result_list_block(records, total or len(records), browse_action(records) is not None))
    names = [d["name"] for d in docs if d.get("name") and (d.get("has_text") or d.get("metadata"))]
    if names:
        blocks.append(
            {"type": "bullets", "title": "From the document", "items": [{"label": "File", "value": n} for n in names]}
        )
    asked = question.strip().casefold()
    ups = [u for u in follow_ups if u.casefold() != asked]
    blocks.extend(suggestion_block(ups))
    return blocks


def _row_from_card(card: dict[str, Any]) -> dict[str, Any]:
    """Compact row from a search-hit card: title plus where it lives."""
    ids = card.get("id") if isinstance(card.get("id"), dict) else {}
    kind = str(card.get("type") or "")
    if kind == "document":
        where = [ids.get("repositoryName")]
    elif kind in {"ticket", "request", "workflow"}:
        where = [ids.get("workflowName"), ids.get("requestNo")]
    elif kind in {"form", "master"}:
        where = [ids.get("formName")]
    else:
        where = [card.get("subtitle")]
    subtitle = " · ".join(str(w) for w in where if w)
    return {"title": card.get("title") or "", "subtitle": subtitle, "type": kind, "id": card.get("id")}


def search_result_blocks(
    reply: str,
    blocks: list[dict[str, Any]],
    can_view_all: bool,
    follow_ups: list[str],
    question: str,
) -> list[dict[str, Any]]:
    """Keyword-search answer in the same compact style as the data answers.

    Replaces the big grouped cards and the filters box with one slim list
    (five rows, View all for the rest) and the model's follow-ups.
    """
    cards: list[dict[str, Any]] = []
    for block in blocks:
        if block.get("type") == "cards":
            cards.extend(c for c in (block.get("items") or []) if isinstance(c, dict))
    out: list[dict[str, Any]] = [{"type": "paragraph", "text": reply}]
    if cards:
        rows = [_row_from_card(c) for c in cards]
        out.append(
            {
                "type": "result_list",
                "items": rows[:_SHOWN],
                "total": len(rows),
                "viewAll": bool(can_view_all and len(rows) > _SHOWN),
            }
        )
    asked = question.strip().casefold()
    out.extend(suggestion_block([u for u in follow_ups if u.casefold() != asked]))
    return out


_QUESTION_START = re.compile(
    r"^(how|what|which|who|where|when|why|is|are|was|were|did|does|do|can|could|tell|show me)\b", re.I
)


def not_found_blocks(query: str = "", question: str = "") -> tuple[str, list[dict[str, Any]]]:
    """Plain not-found reply.

    Names the searched value only for a lookup the user typed as a value
    ("documents from APEX"), never for a sentence, where the keyword is just
    what was left after stripping words ("many").
    """
    typed = (question or "").strip()
    is_question = typed.endswith("?") or bool(_QUESTION_START.match(typed))
    if query and not is_question:
        head = f"I couldn't find anything for \u201c{query}\u201d."
    else:
        head = "I couldn't find anything that matches that."
    text = f"{head} Try a name, a document or request number, or ask me what's available."
    blocks = [{"type": "paragraph", "text": text}]
    blocks.extend(suggestion_block(["What repositories are available?", "What workflows are available?"]))
    return text, blocks
