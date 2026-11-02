"""The failover policy from Burgr's guide ("Failover and retries"), tested on its own: no network, no LiteLLM."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from app.llm.failover import (
    RETRY,
    SKIP,
    AllModelsFailed,
    FailoverPolicy,
    backoff_delay,
    classify_error,
    failover_candidates,
    run_with_failover,
)


class HttpError(Exception):
    def __init__(self, status: int):
        super().__init__(f"HTTP {status}")
        self.status_code = status


def _named(name: str) -> Exception:
    return type(name, (Exception,), {})("boom")


# ----------------------------------------------------------------- what counts as temporary

@pytest.mark.parametrize("status", [408, 409, 425, 429, 500, 502, 503, 504, 529])
def test_temporary_http_errors_are_retried(status):
    assert classify_error(HttpError(status)) == RETRY


@pytest.mark.parametrize("status", [400, 401, 403, 404, 413, 422])
def test_client_errors_are_not_retried_the_same_call_would_fail_again(status):
    assert classify_error(HttpError(status)) == SKIP


def test_the_status_can_sit_on_a_response_object():
    exc = Exception("x")
    exc.response = SimpleNamespace(status_code=503)
    assert classify_error(exc) == RETRY


@pytest.mark.parametrize("exc", [asyncio.TimeoutError(), TimeoutError(), ConnectionError(), ConnectionResetError()])
def test_timeouts_and_dropped_connections_are_retried(exc):
    assert classify_error(exc) == RETRY


@pytest.mark.parametrize("name", ["Timeout", "APIConnectionError", "RateLimitError", "ServiceUnavailableError", "InternalServerError"])
def test_provider_library_error_names_are_recognised_without_importing_the_library(name):
    assert classify_error(_named(name)) == RETRY


@pytest.mark.parametrize("exc", [ValueError("x"), KeyError("k"), _named("BadRequestError"), _named("AuthenticationError")])
def test_anything_we_cannot_place_moves_on_instead_of_hammering_the_model(exc):
    assert classify_error(exc) == SKIP


# -------------------------------------------------------------------------------- the wait

def test_the_wait_doubles_and_is_capped():
    policy = FailoverPolicy(backoff_seconds=0.5, backoff_cap_seconds=8.0, jitter=0.0)
    assert [backoff_delay(n, policy) for n in (1, 2, 3, 4, 5, 6, 7, 20)] == [0.5, 1.0, 2.0, 4.0, 8.0, 8.0, 8.0, 8.0]


def test_jitter_swings_the_wait_by_a_quarter_and_never_past_the_cap():
    policy = FailoverPolicy(backoff_seconds=1.0, backoff_cap_seconds=8.0, jitter=0.25)
    assert backoff_delay(1, policy, rng=lambda: 0.0) == pytest.approx(0.75)
    assert backoff_delay(1, policy, rng=lambda: 1.0) == pytest.approx(1.25)
    assert backoff_delay(10, policy, rng=lambda: 1.0) == 8.0


def test_a_zero_backoff_means_no_waiting():
    assert backoff_delay(3, FailoverPolicy(backoff_seconds=0.0)) == 0.0


# ------------------------------------------------------------------------------ the policy

def test_the_defaults_are_the_documented_ones():
    p = FailoverPolicy()
    assert (p.attempts_per_model, p.models_to_try, p.backoff_seconds, p.backoff_cap_seconds) == (3, 4, 0.5, 8.0)


def test_a_bad_setting_cannot_mean_never_call_the_model():
    p = FailoverPolicy(attempts_per_model=0, models_to_try=-5, backoff_seconds=-1, jitter=9)
    assert p.attempts_per_model == 1 and p.models_to_try == 1 and p.backoff_seconds == 0.0 and p.jitter == 1.0


def test_settings_feed_the_policy():
    s = SimpleNamespace(llm_attempts_per_model=2, llm_models_to_try=3, llm_backoff_seconds=0.1, llm_backoff_cap_seconds=1.0)
    p = FailoverPolicy.from_settings(s)
    assert (p.attempts_per_model, p.models_to_try, p.backoff_seconds, p.backoff_cap_seconds) == (2, 3, 0.1, 1.0)


# ------------------------------------------------------------------------------- the loop

class Script:
    """A fake model call: each model has a list of outcomes (an exception to raise, or a value to return)."""

    def __init__(self, plan: dict[str, list]):
        self.plan = {k: list(v) for k, v in plan.items()}
        self.calls: list[str] = []

    async def __call__(self, candidate: str):
        self.calls.append(candidate)
        outcome = self.plan[candidate].pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


class Sleeps:
    def __init__(self):
        self.waits: list[float] = []

    async def __call__(self, seconds: float):
        self.waits.append(seconds)


NO_JITTER = FailoverPolicy(jitter=0.0)


async def test_the_first_model_answering_ends_it():
    call = Script({"a": ["ok-a"], "b": ["ok-b"]})
    result = await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=Sleeps())

    assert result.value == "ok-a" and result.model == "a" and call.calls == ["a"]
    assert not result.fell_back and [a.outcome for a in result.attempts] == ["ok"]


async def test_a_temporary_error_waits_then_retries_the_same_model():
    call = Script({"a": [HttpError(429), HttpError(503), "ok-a"]})
    sleeps = Sleeps()
    result = await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=sleeps)

    assert result.value == "ok-a" and call.calls == ["a", "a", "a"]
    assert sleeps.waits == [0.5, 1.0]
    assert [a.outcome for a in result.attempts] == [RETRY, RETRY, "ok"]
    assert not result.fell_back


async def test_after_the_tries_on_one_model_the_next_model_is_used():
    call = Script({"a": [HttpError(500)] * 3, "b": ["ok-b"]})
    result = await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=Sleeps())

    assert result.value == "ok-b" and call.calls == ["a", "a", "a", "b"]
    assert result.fell_back and result.models_tried == ["a", "b"]


@pytest.mark.parametrize("status", [400, 401, 403, 404])
async def test_a_client_error_moves_straight_to_the_next_model_without_retrying(status):
    call = Script({"a": [HttpError(status)], "b": ["ok-b"]})
    sleeps = Sleeps()
    result = await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=sleeps)

    assert result.value == "ok-b" and call.calls == ["a", "b"] and sleeps.waits == []


async def test_every_model_failing_raises_with_the_last_error_and_the_whole_story():
    call = Script({"a": [HttpError(401)], "b": [HttpError(503)] * 3})
    with pytest.raises(AllModelsFailed) as raised:
        await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=Sleeps())

    assert isinstance(raised.value.last_error, HttpError) and raised.value.last_error.status_code == 503
    assert raised.value.models_tried == ["a", "b"]
    assert [(a.model, a.number, a.status_code) for a in raised.value.attempts] == [
        ("a", 1, 401), ("b", 1, 503), ("b", 2, 503), ("b", 3, 503)]


async def test_at_most_four_models_and_twelve_calls_by_default():
    call = Script({m: [HttpError(500)] * 3 for m in "abcde"})
    with pytest.raises(AllModelsFailed):
        await run_with_failover(list("abcde"), call, policy=NO_JITTER, sleep=Sleeps())

    assert call.calls == ["a"] * 3 + ["b"] * 3 + ["c"] * 3 + ["d"] * 3     # "e" is never tried: 12 calls


async def test_one_try_and_one_model_behaves_like_a_plain_call():
    call = Script({"a": [HttpError(503)], "b": ["ok-b"]})
    with pytest.raises(AllModelsFailed):
        await run_with_failover(["a", "b"], call, policy=FailoverPolicy(attempts_per_model=1, models_to_try=1), sleep=Sleeps())

    assert call.calls == ["a"]


async def test_cancellation_is_never_swallowed():
    async def call(_):
        raise asyncio.CancelledError()

    with pytest.raises(asyncio.CancelledError):
        await run_with_failover(["a", "b"], call, policy=NO_JITTER, sleep=Sleeps())


async def test_an_empty_list_is_a_programming_error_not_a_silent_success():
    with pytest.raises(ValueError):
        await run_with_failover([], Script({}), policy=NO_JITTER, sleep=Sleeps())


async def test_latency_is_recorded_per_attempt():
    ticks = iter([0.0, 0.2, 1.0, 1.5])
    result = await run_with_failover(["a"], Script({"a": ["ok"]}), policy=NO_JITTER, sleep=Sleeps(), clock=lambda: next(ticks))
    assert result.attempts[0].latency_ms == pytest.approx(200.0)


# -------------------------------------------------------------------- which models, in order

def _c(name: str, **extra) -> dict:
    return {"model": name, **extra}


def test_with_no_list_it_is_just_the_one_model_as_before():
    assert failover_candidates(_c("a")) == [_c("a")]


def test_order_is_the_choice_then_burghers_ranking_then_the_rest_of_the_list():
    out = failover_candidates(_c("c"), ranked=[_c("c"), _c("b")], pool=[_c("a"), _c("b"), _c("c"), _c("d")])
    assert [m["model"] for m in out] == ["c", "b", "a", "d"]


def test_the_same_model_under_another_provider_prefix_is_not_listed_twice():
    out = failover_candidates(_c("azure/gpt-4.1-mini"), ranked=[_c("gpt-4.1-mini")], pool=[_c("openai/GPT-4.1-MINI"), _c("gpt-5-nano")])
    assert [m["model"] for m in out] == ["azure/gpt-4.1-mini", "gpt-5-nano"]


def test_entries_without_a_model_are_ignored():
    assert [m["model"] for m in failover_candidates(_c("a"), pool=[{}, {"model": ""}, "x", None, _c("b")])] == ["a", "b"]  # type: ignore[list-item]
