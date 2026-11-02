"""Smart retry: checking answers inside our app (Burgr guide, "Smart retry: checking answers in your app").

Ported from Burgr's reference helper (`judge`, `QUALITY_STATS`, `_report`) so the checks and report fields are the ones
Burgr documents. Everything here runs in our process. Nothing is sent to Burgr except, when an owner switches reports on
in Burgr and BURGR_REPORT_QUALITY is true, the metadata Burgr lists: never the question and never the answer.
"""
from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from typing import Any, Optional

import httpx

logger = logging.getLogger("orchestrator.llm")

STATS: dict[str, Any] = {"checked": 0, "failed": 0, "escalated": 0, "reasons": {}}

_TRUNCATED = {"length", "max_tokens", "max_tokens_reached"}
_BLOCKED = {"content_filter", "safety", "refusal", "recitation"}
_REFUSAL = re.compile(r"^\W*(i'?m sorry|i am sorry|sorry,|i cannot|i can'?t|i'?m unable|i am unable|as an ai)\b", re.I)
_REPORT_REASONS = {"empty", "truncated", "blocked", "refusal", "not_json", "missing_fields", "validator", "low_confidence"}
_REPORT_FINISH = {
    "stop", "length", "content_filter", "tool_calls", "function_call", "end_turn", "max_tokens", "stop_sequence",
    "safety", "recitation", "refusal",
}


def judge(text: str, finish_reason: Optional[str], avg_logprob: Optional[float], check: dict[str, Any]) -> tuple[bool, list[str]]:
    """Is this answer good enough? Free checks, no network. Returns (ok, reasons)."""
    reasons: list[str] = []
    text = (text or "").strip()
    finish = str(finish_reason or "").lower()
    if len(text) < int(check.get("min_chars", 1)):
        reasons.append("empty")
    if finish in _TRUNCATED:
        reasons.append("truncated")
    if finish in _BLOCKED:
        reasons.append("blocked")
    if _REFUSAL.search(text[:200]):
        reasons.append("refusal")
    if check.get("json_keys"):
        try:
            obj = json.loads(re.sub(r"^`{3}(?:json)?\s*|\s*`{3}$", "", text))      # also accepts an answer wrapped in a code fence
            if not isinstance(obj, dict) or any(obj.get(k) in (None, "") for k in check["json_keys"]):
                reasons.append("missing_fields")
        except ValueError:
            reasons.append("not_json")
    if check.get("min_confidence") and avg_logprob is not None and math.exp(avg_logprob) < float(check["min_confidence"]):
        reasons.append("low_confidence")      # only when the provider returned token probabilities; otherwise silent
    if check.get("validator"):
        try:
            verdict: Any = check["validator"](text)
        except Exception:
            verdict = False
        ok, why = verdict if isinstance(verdict, tuple) else (verdict, "validator")
        if not ok:
            reasons.append(str(why))
    return (not reasons), reasons


def record(ok: bool, reasons: list[str], *, escalated: bool = False) -> None:
    STATS["checked"] += 1
    if not ok:
        STATS["failed"] += 1
        for reason in reasons:
            STATS["reasons"][reason] = STATS["reasons"].get(reason, 0) + 1
    if escalated:
        STATS["escalated"] += 1
    try:
        from app.control.metrics import record_answer_check

        # Your own validator reasons are reported as "custom" (Burgr's rule too), which also keeps the labels bounded.
        record_answer_check(ok=ok, reasons=[r if r in _REPORT_REASONS else "custom" for r in reasons])
    except Exception:
        pass


def report_event(*, fingerprint: Optional[str], provider: str, model: str, ok: bool, reasons: list[str], attempt: int,
                 mode: str, finish_reason: Optional[str], avg_logprob: Optional[float], latency_ms: Optional[float]) -> dict[str, Any]:
    """The fields Burgr accepts at POST /v1/quality: fixed codes only, so it cannot carry the question or the answer."""
    finish = str(finish_reason or "unknown").lower()
    event: dict[str, Any] = {
        "fingerprint": fingerprint, "provider": provider, "model": model, "ok": ok, "attempt": attempt, "mode": mode,
        "escalated": attempt > 1,
        "reasons": [r if r in _REPORT_REASONS else "custom" for r in reasons],
        "finish_reason": finish if finish in _REPORT_FINISH else ("unknown" if finish == "unknown" else "other"),
    }
    if avg_logprob is not None:
        event["avg_logprob"] = max(-30.0, min(0.0, float(avg_logprob)))
    if latency_ms is not None:
        event["latency_ms"] = round(float(latency_ms))
    return event


async def send_report(event: dict[str, Any], *, settings: Any) -> None:
    """Fire and forget: a failed report never slows or fails the call."""
    key = (getattr(settings, "burgr_api_key", None) or "").strip()
    if not key:
        return
    url = (settings.burgr_api_base or "https://burgr.ai").rstrip("/") + "/v1/quality"
    try:
        async with httpx.AsyncClient(timeout=float(settings.burgr_timeout_seconds or 1.5)) as client:
            await client.post(url, json={"events": [event]}, headers={"Authorization": f"Bearer {key}"})
    except Exception:
        pass


def start_report(event: dict[str, Any], *, settings: Any) -> None:
    try:
        task = asyncio.get_running_loop().create_task(send_report(event, settings=settings))
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)
    except RuntimeError:
        pass


_tasks: set[asyncio.Task] = set()
