"""Understand a question before choosing a data source.

The old chatbot reduced every message to a keyword. This step first decides
what the user is asking for:

- records: filter / count / total workflow or form data ("invoices due in 12 days")
- lookup:  find a named file, ticket or phrase (keyword search, as before)
- chat:    anything else

Instructions for the model live in the `chatbot` skill pack
(skills/chatbot/SKILL.md + rules/*.mdc), so the same structure can be reused
or overridden per tenant. If the model is off or fails, deterministic rules
cover the common date questions; everything else falls back to lookup.
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Optional

from app.agent_skills.loader import get_skill
from app.chatbot.search_plan import _parse_json_object, chat_with_keyword_preset, search_llm_enabled
from app.global_search.records import FILTER_OPS, RecordFilter
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot.question_plan")

_MODES = {"records", "documents", "lookup", "chat"}
_AGGREGATES = {"count", "list", "sum"}

_JSON_CONTRACT_REMINDER = "Reply with the JSON object only."


@dataclass(frozen=True)
class QuestionPlan:
    mode: str  # records | lookup | chat
    aggregate: str = "list"
    filters: tuple[RecordFilter, ...] = ()
    keyword: str = ""
    source: str = "rules"
    usage: Optional[dict] = field(default=None, compare=False)


_NUM = r"(\d{1,3})"
_IN_DAYS_RE = re.compile(rf"\bdue\s+in\s+{_NUM}\s+days?\b", re.I)
_WITHIN_RE = re.compile(rf"\b(?:due\s+)?(?:within|in\s+the\s+next|over\s+the\s+next|next)\s+{_NUM}\s+days?\b", re.I)
_OVERDUE_RE = re.compile(r"\b(overdue|past\s+due|late)\b", re.I)
_TODAY_RE = re.compile(r"\bdue\s+(?:today|tomorrow|this\s+week|next\s+week)\b", re.I)
_DOC_QA_RE = re.compile(
    r"\b(summari[sz]e|summary\s+of|what\s+does\s+.+\s+say|explain|key\s+terms|what(?:'s|\s+is)\s+in)\b",
    re.I,
)
_DUE_ANY_RE = re.compile(r"\b(?:how\s+many|count|number\s+of|list|show)\b.*\bdue\b", re.I)
_COUNT_INVOICES_RE = re.compile(r"\b(?:how\s+many|count|number\s+of|total)\b[^?.!]*\binvoices?\b", re.I)
_PENDING_RE = re.compile(r"\b(pending|outstanding|unpaid|not\s+paid)\b", re.I)
_COUNT_RE = re.compile(r"\b(how\s+many|count|number\s+of)\b", re.I)


_COUNT_ANY_RE = re.compile(r"\b(?:how\s+many|count|number\s+of|total|list|show)\b", re.I)


def workflow_in_message(message: str, catalog: Optional[dict[str, list[str]]]) -> str:
    """The tenant workflow the user named ("RFQ Process"), longest name first."""
    text = (message or "").casefold()
    for name in sorted((catalog or {}).get("workflows") or [], key=len, reverse=True):
        key = name.casefold().strip()
        if len(key) >= 3 and key in text:
            return name
    return ""


def plan_from_rules(message: str, catalog: Optional[dict[str, list[str]]] = None) -> Optional[QuestionPlan]:
    """Cover common questions when no model is available."""
    text = message or ""
    named = workflow_in_message(text, catalog)
    if named and _COUNT_ANY_RE.search(text):
        return QuestionPlan(
            mode="records",
            aggregate="count" if re.search(r"how\s+many|count|number\s+of|total", text, re.I) else "list",
            filters=(RecordFilter("workflow", "contains", named),),
            source="rules",
        )
    filters: list[RecordFilter] = []
    if m := _IN_DAYS_RE.search(text):
        filters.append(RecordFilter("due_date", "in_days", m.group(1)))
    elif m := _WITHIN_RE.search(text):
        filters.append(RecordFilter("due_date", "within_days", m.group(1)))
    elif _OVERDUE_RE.search(text):
        filters.append(RecordFilter("due_date", "overdue"))
    elif m := _TODAY_RE.search(text):
        phrase = m.group(0).lower()
        days = {"today": ("within_days", "0"), "tomorrow": ("in_days", "1"),
                "this week": ("within_days", "7"), "next week": ("within_days", "14")}
        for key, (op, val) in days.items():
            if key in phrase:
                filters.append(RecordFilter("due_date", op, val))
                break
    if not filters and (
        _COUNT_INVOICES_RE.search(text)
        or _DUE_ANY_RE.search(text)
        or (_PENDING_RE.search(text) and re.search(r"\binvoices?\b", text, re.I))
    ):
        filters.append(RecordFilter("due_date", "any"))
    if not filters:
        if _DOC_QA_RE.search(text):
            from app.chatbot.search_scope import search_text_for_scope

            keyword = search_text_for_scope(_DOC_QA_RE.sub(" ", text), "repository")
            if keyword:
                return QuestionPlan(mode="documents", keyword=keyword, source="rules")
        return None
    aggregate = "count" if _COUNT_RE.search(text) else "list"
    return QuestionPlan(mode="records", aggregate=aggregate, filters=tuple(filters), source="rules")


def _parse_filters(raw: Any) -> tuple[RecordFilter, ...]:
    out: list[RecordFilter] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        flt = RecordFilter(
            field=str(item.get("field") or "").strip().lower(),
            op=str(item.get("op") or "").strip().lower(),
            value=str(item.get("value") if item.get("value") is not None else "").strip(),
        )
        if flt.valid() and flt.op in FILTER_OPS:
            out.append(flt)
    return tuple(out)


def plan_from_model_json(data: dict[str, Any], *, usage: Optional[dict] = None) -> Optional[QuestionPlan]:
    mode = str(data.get("mode") or "").strip().lower()
    if mode not in _MODES:
        return None
    aggregate = str(data.get("aggregate") or "list").strip().lower()
    if aggregate not in _AGGREGATES:
        aggregate = "list"
    filters = _parse_filters(data.get("filters"))
    keyword = str(data.get("keyword") or "").strip()[:200]
    if mode == "records" and not filters:
        mode = "lookup"
    if mode == "documents" and not keyword:
        mode = "lookup"
    return QuestionPlan(
        mode=mode,
        aggregate=aggregate,
        filters=filters,
        keyword=keyword,
        source="model",
        usage=usage,
    )


def _history_snippet(history: Optional[list[dict[str, str]]]) -> list[dict[str, str]]:
    out = []
    for item in (history or [])[-6:]:
        if isinstance(item, dict) and item.get("role") and item.get("content"):
            out.append({"role": str(item["role"]), "content": str(item["content"])[:300]})
    return out


async def plan_question(
    llm: LLMAdapter,
    *,
    message: str,
    history: Optional[list[dict[str, str]]] = None,
    today: Optional[date] = None,
    focus: Optional[dict[str, str]] = None,
    catalog: Optional[dict[str, list[str]]] = None,
) -> Optional[QuestionPlan]:
    """Model plan guided by the chatbot skill pack; rules if it is unavailable.

    Returns None when the question is not about structured records, so the
    caller keeps its existing keyword flow.
    """
    today = today or date.today()
    rules = plan_from_rules(message, catalog)
    if not search_llm_enabled():
        return rules
    try:
        system = get_skill("chatbot").system_prompt + "\n\n" + _JSON_CONTRACT_REMINDER
    except Exception:
        logger.warning("chatbot_skill_missing")
        return rules
    payload = {
        "today": today.isoformat(),
        "message": message,
        "history": _history_snippet(history),
        "focus": focus,
        "catalog": catalog or {},
    }
    try:
        result = await chat_with_keyword_preset(
            llm,
            [
                {"role": "system", "content": system},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            event="chatbot_question_plan",
        )
    except Exception as exc:
        logger.warning("chatbot_question_plan_failed", extra={"error_type": type(exc).__name__})
        return rules
    content = str(result.get("content") or "")
    data = _parse_json_object(content)
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    plan = plan_from_model_json(data, usage=usage) if data else None
    logger.info(
        "chatbot_question_plan_result",
        extra={
            "parsed": bool(data),
            "mode": plan.mode if plan else "",
            "content_len": len(content),
            "rules_mode": rules.mode if rules else "",
        },
    )
    if plan is None:
        return rules
    if plan.mode in {"records", "documents"}:
        return rules if (rules and plan.mode == "documents" and rules.mode == "records") else plan
    # A lookup/chat answer from the model: rules still win for clear date questions.
    if rules:
        return rules
    if plan.mode == "chat" or (plan.mode == "lookup" and plan.keyword):
        return plan
    return None
