"""Remember what the last answer was about, so "when did they send it?" works.

The model is asked to resolve "they / it / that" from history, but a small
model misses it often. This keeps a tiny per-session focus (the vendor or
record the last records answer was about) and applies it in code when a
follow-up has a pronoun and no target of its own. Best effort: without Redis
it simply does nothing.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from app.chatbot.question_plan import QuestionPlan
from app.global_search.records import RecordFilter

logger = logging.getLogger("orchestrator.chatbot.focus")

_TTL_SECONDS = 3600
_PRONOUN_RE = re.compile(r"\b(they|them|their|it|its|that|those|this|these|he|she|his|her|the\s+(?:invoice|document|file|pdf))\b", re.I)


class FocusStore:
    def __init__(self, redis_client: Any):
        self._redis = redis_client

    @staticmethod
    def _key(session_id: str) -> str:
        return f"chatbot:focus:{session_id}"

    async def get(self, session_id: str) -> Optional[dict[str, str]]:
        if self._redis is None or not session_id:
            return None
        try:
            raw = await self._redis.get(self._key(session_id))
            data = json.loads(raw) if raw else None
        except Exception:
            return None
        return data if isinstance(data, dict) and data.get("text") else None

    async def set(self, session_id: str, focus: Optional[dict[str, str]]) -> None:
        if self._redis is None or not session_id or not focus:
            return
        try:
            await self._redis.set(self._key(session_id), json.dumps(focus), ex=_TTL_SECONDS)
        except Exception:
            logger.warning("chatbot_focus_save_failed")


def focus_from_records(records: list[dict[str, Any]]) -> Optional[dict[str, str]]:
    """The one vendor/party the answer was about, if there is exactly one."""
    vendors = {str(r.get("vendor") or "").strip() for r in records if r.get("vendor")}
    if len(vendors) == 1:
        vendor = vendors.pop()
        label = str(records[0].get("number") or vendor) if len(records) == 1 else vendor
        return {"text": vendor, "label": label}
    if len(records) == 1 and records[0].get("number"):
        number = str(records[0]["number"])
        return {"text": number, "label": number}
    return None


def resolve_followup(
    plan: Optional[QuestionPlan],
    message: str,
    history: Optional[list[dict[str, str]]],
    focus: Optional[dict[str, str]],
) -> Optional[QuestionPlan]:
    """Drop invented filter values; apply the session focus to pronoun follow-ups."""
    grounded = " ".join(
        [message or ""]
        + [str(h.get("content") or "") for h in (history or []) if isinstance(h, dict)]
        + [str((focus or {}).get("text") or ""), str((focus or {}).get("label") or "")]
    ).casefold()
    if plan is not None and plan.mode == "records":
        kept = tuple(
            f for f in plan.filters if f.field != "text" or (f.value or "").strip().casefold() in grounded
        )
        if kept != plan.filters:
            plan = QuestionPlan(
                mode="records" if kept else "lookup", aggregate=plan.aggregate, filters=kept,
                keyword=plan.keyword, source=plan.source, usage=plan.usage,
            )
    has_text_target = (
        plan is not None
        and plan.mode == "records"
        and any(f.field == "text" and (f.value or "").strip().casefold() in (message or "").casefold() for f in plan.filters)
    )
    keep_as_is = plan is not None and (plan.mode in {"chat", "documents"} or has_text_target)
    if focus and _PRONOUN_RE.search(message or "") and not keep_as_is:
        return QuestionPlan(
            mode="records",
            aggregate="list",
            filters=(RecordFilter("text", "contains", focus["text"]),),
            source="focus",
            usage=plan.usage if plan else None,
        )
    return plan
