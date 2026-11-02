"""Failover for model calls: retry a temporary error, then move to the next model.

This is the policy Burgr's guide documents (https://burgr.ai/#/docs, "Failover and retries"). Burgr only supplies the
ranked list of models; **our code performs the failover**, because Burgr never sees a model call.

  * temporary errors (429, 408, 409, 425, any 5xx, a timeout, a dropped connection): wait, then try the same model
    again, up to `attempts_per_model` tries in all, then the next model
  * 400, 401, 403, 404 and any other client error: the same call would fail the same way, so go to the next model
  * at most `models_to_try` models, then the last error is raised
  * the wait doubles each time, with a little randomness, and is never more than `backoff_cap_seconds`

With attempts_per_model=1 and models_to_try=1 this does nothing but call once, exactly as before.

This module is pure: no network, no LiteLLM, no logging of prompts or keys. It is unit-tested on its own.
"""
from __future__ import annotations

import asyncio
import random
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Generic, Optional, Sequence, TypeVar

T = TypeVar("T")

RETRY = "retry"   # a temporary error: try the same model again
SKIP = "skip"     # the same call would fail the same way: move to the next model

_RETRYABLE_STATUS = frozenset({408, 409, 425, 429})
# LiteLLM and httpx error class names, so classification works without importing either.
_RETRYABLE_NAMES = frozenset({
    "Timeout", "TimeoutError", "ReadTimeout", "ConnectTimeout", "APITimeoutError", "APIConnectionError",
    "ConnectError", "ReadError", "RemoteProtocolError", "ServiceUnavailableError", "InternalServerError",
    "RateLimitError", "BadGatewayError", "OverloadedError", "ConnectionError",
})


@dataclass(frozen=True)
class FailoverPolicy:
    attempts_per_model: int = 3
    models_to_try: int = 4
    backoff_seconds: float = 0.5
    backoff_cap_seconds: float = 8.0
    jitter: float = 0.25  # +/- 25% of each wait

    def __post_init__(self) -> None:
        # Never let a bad setting turn into "never call the model".
        object.__setattr__(self, "attempts_per_model", max(1, int(self.attempts_per_model)))
        object.__setattr__(self, "models_to_try", max(1, int(self.models_to_try)))
        object.__setattr__(self, "backoff_seconds", max(0.0, float(self.backoff_seconds)))
        object.__setattr__(self, "backoff_cap_seconds", max(0.0, float(self.backoff_cap_seconds)))
        object.__setattr__(self, "jitter", min(max(float(self.jitter), 0.0), 1.0))

    @classmethod
    def from_settings(cls, settings: Any) -> "FailoverPolicy":
        return cls(
            attempts_per_model=getattr(settings, "llm_attempts_per_model", 3),
            models_to_try=getattr(settings, "llm_models_to_try", 4),
            backoff_seconds=getattr(settings, "llm_backoff_seconds", 0.5),
            backoff_cap_seconds=getattr(settings, "llm_backoff_cap_seconds", 8.0),
        )


def _status_of(exc: BaseException) -> Optional[int]:
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
    try:
        return int(status) if status is not None else None
    except (TypeError, ValueError):
        return None


def classify_error(exc: BaseException) -> str:
    """RETRY for a temporary error, SKIP for one that will not get better on the same model.

    An error we cannot place is SKIP: moving on is safer than hammering a model that may be refusing us.
    """
    status = _status_of(exc)
    if status is not None:
        if status in _RETRYABLE_STATUS or status >= 500:
            return RETRY
        if 400 <= status < 500:
            return SKIP
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError, ConnectionError)):
        return RETRY
    if type(exc).__name__ in _RETRYABLE_NAMES:
        return RETRY
    return SKIP


def backoff_delay(attempt: int, policy: FailoverPolicy, rng: Callable[[], float] = random.random) -> float:
    """Seconds to wait after failed attempt number `attempt` (1 = the first try): 0.5, 1, 2, ... capped."""
    base = min(policy.backoff_cap_seconds, policy.backoff_seconds * (2 ** max(0, attempt - 1)))
    swing = 1.0 + policy.jitter * (2.0 * rng() - 1.0)
    return min(policy.backoff_cap_seconds, max(0.0, base * swing))


@dataclass
class Attempt:
    model: str
    number: int            # 1-based try on this model
    ok: bool
    outcome: str           # "ok", RETRY or SKIP
    error_type: Optional[str] = None
    status_code: Optional[int] = None
    latency_ms: float = 0.0


@dataclass
class FailoverResult(Generic[T]):
    value: T
    model: str
    attempts: list[Attempt] = field(default_factory=list)

    @property
    def fell_back(self) -> bool:
        """True when the answer came from a model other than the first one tried."""
        return bool(self.attempts) and self.attempts[0].model != self.model

    @property
    def models_tried(self) -> list[str]:
        seen: list[str] = []
        for attempt in self.attempts:
            if attempt.model not in seen:
                seen.append(attempt.model)
        return seen


class AllModelsFailed(Exception):
    """Every model in the list failed. `last_error` is the final provider error (never shown to callers as-is)."""

    def __init__(self, last_error: BaseException, attempts: list[Attempt]):
        super().__init__("every model in the failover list failed")
        self.last_error = last_error
        self.attempts = attempts

    @property
    def models_tried(self) -> list[str]:
        seen: list[str] = []
        for attempt in self.attempts:
            if attempt.model not in seen:
                seen.append(attempt.model)
        return seen


async def run_with_failover(
    candidates: Sequence[Any],
    call: Callable[[Any], Awaitable[T]],
    *,
    policy: FailoverPolicy,
    label: Callable[[Any], str] = str,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    rng: Callable[[], float] = random.random,
    clock: Callable[[], float] = time.perf_counter,
) -> FailoverResult[T]:
    """Call `candidates` in order under `policy`. Returns the first answer, or raises AllModelsFailed.

    `call(candidate)` does one model call and raises on failure. Cancellation is never swallowed.
    """
    if not candidates:
        raise ValueError("run_with_failover needs at least one candidate")

    attempts: list[Attempt] = []
    last_error: Optional[BaseException] = None

    for candidate in list(candidates)[: policy.models_to_try]:
        name = label(candidate)
        for number in range(1, policy.attempts_per_model + 1):
            started = clock()
            try:
                value = await call(candidate)
            except Exception as exc:  # CancelledError is a BaseException and passes through
                outcome = classify_error(exc)
                attempts.append(Attempt(
                    model=name, number=number, ok=False, outcome=outcome,
                    error_type=type(exc).__name__, status_code=_status_of(exc),
                    latency_ms=(clock() - started) * 1000.0,
                ))
                last_error = exc
                if outcome == RETRY and number < policy.attempts_per_model:
                    await sleep(backoff_delay(number, policy, rng))
                    continue
                break  # give up on this model: next one
            attempts.append(Attempt(model=name, number=number, ok=True, outcome="ok",
                                    latency_ms=(clock() - started) * 1000.0))
            return FailoverResult(value=value, model=name, attempts=attempts)

    assert last_error is not None
    raise AllModelsFailed(last_error, attempts)


def _model_key(candidate: Any) -> str:
    # Our own models: three boxes can serve the same model name, and each Burgr entry is its own place to call.
    if isinstance(candidate, dict) and candidate.get("private_key"):
        return str(candidate["private_key"])
    text = str(candidate.get("model") if isinstance(candidate, dict) else candidate or "").strip().lower()
    return text.split("/", 1)[1] if "/" in text else text


def failover_candidates(primary: dict, ranked: Sequence[dict] = (), pool: Sequence[dict] = ()) -> list[dict]:
    """The models to try, in order: the one chosen, then Burgr's ranked fallbacks, then the rest of the request's list.

    Only models this request is allowed to call are ever included: `ranked` and `pool` come from the request's own
    catalog list, never from anywhere else. Duplicates (the same model under another name) are dropped.
    With no `ranked` and no `pool` the result is just `[primary]`, so a request with no list behaves as before.
    """
    ordered: list[dict] = []
    seen: set[str] = set()
    for item in [primary, *ranked, *pool]:
        if not isinstance(item, dict) or not item.get("model"):
            continue
        key = _model_key(item)
        if key in seen:
            continue
        seen.add(key)
        ordered.append(item)
    return ordered
