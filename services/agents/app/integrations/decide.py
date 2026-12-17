"""EZOFIS Decide: one shared client for the typed-decisions server on our GPU box.

Send the facts (``state``: short named text fields) and one or more ``questions``; get a score per possible answer back::

    result = await decide(
        state={"subject": "...", "sender": "...", "body": "...", "attachment_text": "..."},
        questions={"invoice": {"type": "noul", "instructions": "Is this an invoice?"}},
    )
    result.score("invoice", "noul")  # -> 0.93

Every user (Python code here, the Agent Builder tool ``ez_decide``, the internal endpoint ``POST /internal/decide``) goes through
:func:`decide`, so the settings, limits and logging live in one place. When Decide is switched off, not configured, slow or answers
something unusable, :func:`decide` raises :class:`DecideUnavailable`; callers then fall back to their normal path (usually an LLM).

Logs carry sizes, question names, timings and status codes only: never state text, instructions, answers' text or the key.
"""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional
from urllib.parse import urlsplit

import httpx

from app.config import get_settings

logger = logging.getLogger("orchestrator.decide")

PATH = "/v1/systemone"
MAX_QUESTIONS = 20
MAX_STATE_FIELDS = 20
MAX_INSTRUCTIONS_CHARS = 2000
_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
_LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class DecideUnavailable(Exception):
    """Decide cannot answer right now (off, not configured, timeout, server error, unusable answer). Fall back."""

    def __init__(self, reason: str, message: str):
        super().__init__(message)
        self.reason = reason  # off | not_configured | timeout | unreachable | http_<status> | bad_answer


class DecideInputError(ValueError):
    """The request itself is wrong (bad question name, empty state...). Fix the call; retrying will not help."""


@dataclass
class DecideResult:
    answers: dict[str, dict[str, float]]
    model: str
    ms: int
    truncated: list[str] = field(default_factory=list)  # state fields that were cut to the length limit

    def score(self, question: str, answer: str) -> Optional[float]:
        """The score of one answer of one question, or None when the server did not return it."""
        return self.answers.get(question, {}).get(answer)

    def as_dict(self) -> dict[str, Any]:
        return {"answers": self.answers, "model": self.model, "ms": self.ms, "truncated": self.truncated}


def is_enabled() -> bool:
    s = get_settings()
    return bool(s.decide_enabled and (s.decide_api_key or "").strip() and (s.decide_base_url or "").strip())


def prepare_state(state: Mapping[str, Any], max_chars: int) -> tuple[dict[str, str], list[str]]:
    """Text fields to send: names checked, values made text, empty ones dropped, long ones cut. Returns (state, cut field names)."""
    if not isinstance(state, Mapping) or not state:
        raise DecideInputError("state must be an object with at least one text field")
    if len(state) > MAX_STATE_FIELDS:
        raise DecideInputError(f"state may have at most {MAX_STATE_FIELDS} fields")
    out: dict[str, str] = {}
    cut: list[str] = []
    for name, value in state.items():
        if not isinstance(name, str) or not _NAME.match(name):
            raise DecideInputError(f"state field name {name!r} must be letters, digits or _ (starting with a letter, at most 64)")
        if value is None:
            continue
        if isinstance(value, (dict, list, tuple, set)):
            raise DecideInputError(f"state field {name!r} must be text or a number")
        text = str(value).strip()
        if not text:
            continue
        if len(text) > max_chars:
            text = text[:max_chars]
            cut.append(name)
        out[name] = text
    if not out:
        raise DecideInputError("state has no text to decide on")
    return out, cut


def prepare_questions(questions: Mapping[str, Any]) -> dict[str, dict[str, str]]:
    if not isinstance(questions, Mapping) or not questions:
        raise DecideInputError("questions must be an object with at least one question")
    if len(questions) > MAX_QUESTIONS:
        raise DecideInputError(f"at most {MAX_QUESTIONS} questions per call")
    out: dict[str, dict[str, str]] = {}
    for name, q in questions.items():
        if not isinstance(name, str) or not _NAME.match(name):
            raise DecideInputError(f"question name {name!r} must be letters, digits or _ (starting with a letter, at most 64)")
        if not isinstance(q, Mapping):
            raise DecideInputError(f"question {name!r} must be an object with 'type' and 'instructions'")
        qtype = str(q.get("type") or "").strip()
        instructions = str(q.get("instructions") or "").strip()
        if not qtype or not _NAME.match(qtype):
            raise DecideInputError(f"question {name!r} needs a 'type' (for example 'noul')")
        if not instructions:
            raise DecideInputError(f"question {name!r} needs 'instructions'")
        if len(instructions) > MAX_INSTRUCTIONS_CHARS:
            raise DecideInputError(f"question {name!r}: instructions may be at most {MAX_INSTRUCTIONS_CHARS} characters")
        out[name] = {"type": qtype, "instructions": instructions}
    return out


def _parse_answers(body: Any, asked: Mapping[str, Any]) -> dict[str, dict[str, float]]:
    answers = body.get("answers") if isinstance(body, dict) else None
    if not isinstance(answers, dict):
        raise DecideUnavailable("bad_answer", "EZOFIS Decide returned no answers")
    out: dict[str, dict[str, float]] = {}
    for name in asked:
        scores = answers.get(name)
        if not isinstance(scores, dict):
            continue
        clean = {str(k): float(v) for k, v in scores.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
        if clean:
            out[name] = clean
    if not out:
        raise DecideUnavailable("bad_answer", "EZOFIS Decide answered none of the questions")
    return out


def _client(base_url: str, timeout_s: float, transport: Optional[httpx.AsyncBaseTransport]) -> httpx.AsyncClient:
    # Loopback (the Tailscale sidecar) must never go through a proxy set in the environment.
    loopback = (urlsplit(base_url).hostname or "") in _LOOPBACK
    return httpx.AsyncClient(base_url=base_url, timeout=timeout_s, transport=transport, trust_env=not loopback)


async def decide(
    state: Mapping[str, Any],
    questions: Mapping[str, Any],
    *,
    tenant_id: Optional[str] = None,
    caller: str = "unknown",
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> DecideResult:
    """Ask EZOFIS Decide. Raises :class:`DecideInputError` for a wrong request, :class:`DecideUnavailable` when it cannot answer.

    ``caller`` names the feature for the logs (for example ``mjb_classifier``); ``transport`` is for tests only."""
    s = get_settings()
    if not s.decide_enabled:
        raise DecideUnavailable("off", "EZOFIS Decide is switched off")
    key = (s.decide_api_key or "").strip()
    base = (s.decide_base_url or "").strip().rstrip("/")
    if not key or not base:
        raise DecideUnavailable("not_configured", "EZOFIS Decide has no address or key")

    clean_state, cut = prepare_state(state, max(200, int(s.decide_max_field_chars)))
    clean_questions = prepare_questions(questions)
    payload = {"model": s.decide_model, "state": clean_state, "questions": clean_questions}
    started = time.monotonic()
    log = {"caller": caller, "tenant": tenant_id, "questions": sorted(clean_questions), "state_chars": sum(map(len, clean_state.values())),
           "truncated": cut}
    try:
        async with _client(base, float(s.decide_timeout_s), transport) as client:
            resp = await client.post(PATH, json=payload, headers={"Authorization": f"Bearer {key}"})
    except httpx.TimeoutException:
        logger.warning("decide_failed", extra={**log, "reason": "timeout", "ms": _ms(started)})
        raise DecideUnavailable("timeout", "EZOFIS Decide did not answer in time") from None
    except httpx.HTTPError as exc:
        logger.warning("decide_failed", extra={**log, "reason": "unreachable", "error_type": type(exc).__name__, "ms": _ms(started)})
        raise DecideUnavailable("unreachable", "EZOFIS Decide could not be reached") from None
    if resp.status_code != 200:
        logger.warning("decide_failed", extra={**log, "reason": f"http_{resp.status_code}", "ms": _ms(started)})
        raise DecideUnavailable(f"http_{resp.status_code}", f"EZOFIS Decide answered HTTP {resp.status_code}")
    try:
        body = resp.json()
    except ValueError:
        logger.warning("decide_failed", extra={**log, "reason": "bad_answer", "ms": _ms(started)})
        raise DecideUnavailable("bad_answer", "EZOFIS Decide returned something that is not JSON") from None
    try:
        answers = _parse_answers(body, clean_questions)
    except DecideUnavailable as exc:
        logger.warning("decide_failed", extra={**log, "reason": exc.reason, "ms": _ms(started)})
        raise
    ms = _ms(started)
    logger.info("decide_ok", extra={**log, "answered": sorted(answers), "ms": ms})
    return DecideResult(answers=answers, model=s.decide_model, ms=ms, truncated=cut)


def _ms(started: float) -> int:
    return int((time.monotonic() - started) * 1000)
