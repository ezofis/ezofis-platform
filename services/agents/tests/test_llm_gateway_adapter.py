"""The adapter as the AI gateway's single entry point: failover, Burgr's bounded decision, content modes, decision log.

No network: `litellm.acompletion` and Burgr's HTTP client are replaced. Backoff is set to 0 so tests do not wait.
"""
from __future__ import annotations

import logging
from types import SimpleNamespace

import httpx
import pytest

from app.config import get_settings
from app.llm import adapter as adapter_module
from app.llm import burgr_route, gateway_context
from app.llm.adapter import LLMAdapter, LLMAdapterError

SECRET_PROMPT = "CONFIDENTIAL-INVOICE-TEXT-12345"
SECRET_KEY = "sk-test-secret-key-do-not-log"


class HttpError(Exception):
    def __init__(self, status: int):
        super().__init__(f"HTTP {status}")
        self.status_code = status


def _response(text: str = "answer"):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=text))],
        usage=SimpleNamespace(prompt_tokens=1, completion_tokens=2, total_tokens=3),
    )


def _settings(**changes):
    base = dict(
        llm_attempts_per_model=3, llm_models_to_try=4, llm_backoff_seconds=0.0, llm_backoff_cap_seconds=0.0,
        burgr_api_key=None, burgr_content_mode="full", burgr_no_content_tenants="", burgr_timeout_seconds=1.5,
        llm_request_timeout_seconds=0,
    )
    base.update(changes)
    return get_settings().model_copy(update=base)


@pytest.fixture
def gateway(monkeypatch):
    """Returns a helper to apply settings and script the model calls: {model: [outcome, ...]}."""
    state = SimpleNamespace(calls=[], plan={}, settings=_settings())

    async def fake_acompletion(**kwargs):
        model = kwargs["model"]
        state.calls.append(model)
        outcomes = state.plan.get(model) or ["answer"]
        outcome = outcomes.pop(0) if len(outcomes) > 1 else outcomes[0]
        if isinstance(outcome, BaseException):
            raise outcome
        return _response(outcome)

    def apply(**changes):
        state.settings = _settings(**changes)
        monkeypatch.setattr(adapter_module, "get_settings", lambda: state.settings)
        monkeypatch.setattr(burgr_route, "get_settings", lambda: state.settings)

    monkeypatch.setattr(adapter_module.litellm, "acompletion", fake_acompletion)
    apply()
    state.apply = apply
    burgr_route.reset_breaker()
    burgr_route.ranked_candidates.set([])
    tok1 = burgr_route.request_candidates.set([])
    tok2 = burgr_route.suppress_routing.set(False)
    gateway_context.clear()
    yield state
    burgr_route.request_candidates.reset(tok1)
    burgr_route.suppress_routing.reset(tok2)
    burgr_route.reset_breaker()
    gateway_context.clear()


def _adapter() -> LLMAdapter:
    return LLMAdapter(_settings(llm_model="primary", llm_api_key=SECRET_KEY))


def _pool(*names: str) -> list[dict]:
    return [{"model": n, "api_base": None, "api_key": SECRET_KEY, "api_version": None} for n in names]


MSGS = [{"role": "system", "content": "You extract invoices."}, {"role": "user", "content": SECRET_PROMPT}]


# ------------------------------------------------------------------------------------ failover

async def test_a_temporary_error_is_retried_on_the_same_model(gateway):
    gateway.plan = {"primary": [HttpError(429), HttpError(503), "ok"]}
    out = await _adapter().chat_completion(MSGS)

    assert out["content"] == "ok" and gateway.calls == ["primary"] * 3
    assert out["usage"]["total_tokens"] == 3


async def test_the_next_model_in_the_request_list_is_used_after_the_tries_are_spent(gateway):
    burgr_route.request_candidates.set(_pool("primary", "second"))
    gateway.plan = {"primary": [HttpError(500)], "second": ["from-second"]}
    out = await _adapter().chat_completion(MSGS)

    assert out["content"] == "from-second"
    assert gateway.calls == ["primary", "primary", "primary", "second"]


async def test_a_bad_key_is_not_retried_and_moves_on(gateway):
    burgr_route.request_candidates.set(_pool("primary", "second"))
    gateway.plan = {"primary": [HttpError(401)], "second": ["ok"]}
    await _adapter().chat_completion(MSGS)

    assert gateway.calls == ["primary", "second"]


async def test_routing_suppressed_means_no_other_model_is_ever_called(gateway):
    burgr_route.request_candidates.set(_pool("primary", "second"))
    burgr_route.suppress_routing.set(True)
    gateway.plan = {"primary": [HttpError(401)], "second": ["ok"]}

    with pytest.raises(LLMAdapterError):
        await _adapter().chat_completion(MSGS)
    assert gateway.calls == ["primary"]


async def test_everything_failing_gives_the_same_generic_error_as_before(gateway):
    gateway.plan = {"primary": [HttpError(503)]}
    with pytest.raises(LLMAdapterError, match="currently unavailable") as raised:
        await _adapter().chat_completion(MSGS)

    assert gateway.calls == ["primary"] * 3
    assert "503" not in str(raised.value)


async def test_a_timeout_keeps_its_own_message(gateway):
    gateway.plan = {"primary": [TimeoutError()]}
    with pytest.raises(LLMAdapterError, match="timed out"):
        await _adapter().chat_completion(MSGS)


async def test_one_try_one_model_switches_failover_off(gateway):
    gateway.apply(llm_attempts_per_model=1, llm_models_to_try=1)
    burgr_route.request_candidates.set(_pool("primary", "second"))
    gateway.plan = {"primary": [HttpError(503)]}

    with pytest.raises(LLMAdapterError):
        await _adapter().chat_completion(MSGS)
    assert gateway.calls == ["primary"]


# --------------------------------------------------------------------------------------- Burgr

class FakeBurgr:
    """Replaces httpx.AsyncClient inside burgr_route. `behaviour`: a dict to return, or an exception to raise."""

    def __init__(self, behaviour):
        self.behaviour = behaviour
        self.bodies: list[dict] = []
        self.timeouts: list[float] = []

    def install(self, monkeypatch):
        outer = self

        class Client:
            def __init__(self, timeout=None, **_):
                outer.timeouts.append(timeout)

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                return False

            async def post(self, url, headers=None, json=None):
                outer.bodies.append(json)
                if isinstance(outer.behaviour, BaseException):
                    raise outer.behaviour
                request = httpx.Request("POST", url)
                return httpx.Response(200, json=outer.behaviour, request=request)

        monkeypatch.setattr(burgr_route.httpx, "AsyncClient", Client)
        return self


def _pick(messages=MSGS):
    return burgr_route.pick_candidate(messages, _pool("primary", "second"))


async def test_burgr_is_not_called_without_a_key(gateway, monkeypatch):
    burgr = FakeBurgr({}).install(monkeypatch)
    assert await _pick() is None and burgr.bodies == []


async def test_full_mode_sends_the_whole_conversation_and_uses_the_configured_timeout(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_timeout_seconds=1.5)
    burgr = FakeBurgr({"chosen": {"model": "second"}, "fallback": [{"model": "primary"}], "why": ["r1"]}).install(monkeypatch)
    await _pick()

    assert SECRET_PROMPT in burgr.bodies[0]["prompt"]
    assert burgr.timeouts == [1.5]


async def test_system_only_mode_never_sends_the_users_text(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_content_mode="system_only")
    burgr = FakeBurgr({"chosen": {"model": "second"}}).install(monkeypatch)
    await _pick()

    sent = burgr.bodies[0]["prompt"]
    assert "You extract invoices." in sent and SECRET_PROMPT not in sent


async def test_none_mode_makes_no_call_at_all(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_content_mode="none")
    burgr = FakeBurgr({}).install(monkeypatch)

    assert await _pick() is None and burgr.bodies == []
    assert burgr_route.last_decision()["status"] == "skipped_by_policy"


async def test_a_tenant_on_the_no_content_list_gets_none_even_when_the_default_is_full(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_no_content_tenants="Sovereign-1, other")
    burgr = FakeBurgr({}).install(monkeypatch)
    gateway_context.bind(tenant_id="sovereign-1", intent="ap")

    assert await _pick() is None and burgr.bodies == []


async def test_a_typo_in_the_mode_sends_nothing(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_content_mode="ful")
    burgr = FakeBurgr({}).install(monkeypatch)

    assert await _pick() is None and burgr.bodies == []


async def test_system_only_with_no_system_prompt_sends_nothing(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key", burgr_content_mode="system_only")
    burgr = FakeBurgr({}).install(monkeypatch)

    assert await _pick([{"role": "user", "content": SECRET_PROMPT}]) is None and burgr.bodies == []


async def test_the_breaker_opens_after_three_failures_and_stops_calling_burgr(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key")
    burgr = FakeBurgr(httpx.ConnectTimeout("slow")).install(monkeypatch)
    for _ in range(3):
        assert await _pick() is None
    assert burgr_route.breaker_is_open()

    assert await _pick() is None
    assert len(burgr.bodies) == 3                                   # the fourth never went out
    assert burgr_route.last_decision()["status"] == "breaker_open"


async def test_the_breaker_closes_again_after_thirty_seconds(gateway):
    for _ in range(3):
        burgr_route._breaker_failure(now=1000.0)
    assert burgr_route.breaker_is_open(now=1029.0)
    assert not burgr_route.breaker_is_open(now=1030.5)


async def test_a_success_resets_the_failure_count(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key")
    burgr_route._breaker_failure()
    burgr_route._breaker_failure()
    FakeBurgr({"chosen": {"model": "second"}}).install(monkeypatch)
    await _pick()
    burgr_route._breaker_failure()

    assert not burgr_route.breaker_is_open()


async def test_burghers_ranking_decides_the_fallback_order(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key")
    FakeBurgr({"chosen": {"model": "second"}, "fallback": [{"model": "third"}, {"model": "primary"}]}).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary", "second", "third"))
    gateway.plan = {"second": [HttpError(500)], "third": ["from-third"]}

    out = await _adapter().chat_completion(MSGS)

    assert out["content"] == "from-third"
    assert gateway.calls[:3] == ["second"] * 3 and gateway.calls[3] == "third"


async def test_burgr_down_does_not_stop_the_call(gateway, monkeypatch):
    gateway.apply(burgr_api_key="b-key")
    FakeBurgr(httpx.ConnectError("down")).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary", "second"))

    out = await _adapter().chat_completion(MSGS)
    assert out["content"] == "answer" and gateway.calls == ["primary"]


# ----------------------------------------------------------------------------- the decision log

class _Capture(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.records: list[logging.LogRecord] = []

    def emit(self, record):
        self.records.append(record)


@pytest.fixture
def caplog():
    """Attach straight to the gateway's loggers: other tests reconfigure logging, which hides records from pytest's own capture."""
    handler = _Capture()
    loggers = [logging.getLogger(n) for n in ("orchestrator.llm",)]
    saved = [(lg, lg.level) for lg in loggers]
    for lg in loggers:
        lg.addHandler(handler)
        lg.setLevel(logging.DEBUG)
    handler.set_level = lambda _level: None
    yield handler
    for lg, level in saved:
        lg.removeHandler(handler)
        lg.setLevel(level)


def _gateway_records(caplog):
    return [r for r in caplog.records if r.getMessage() == "llm_gateway_decision"]


async def test_the_decision_is_logged_with_tenant_models_and_attempts(gateway, caplog):
    burgr_route.request_candidates.set(_pool("primary", "second"))
    gateway.plan = {"primary": [HttpError(500)], "second": ["ok"]}
    gateway_context.bind(tenant_id="acme", intent="ap_invoice")
    await _adapter().chat_completion(MSGS)

    (record,) = _gateway_records(caplog)
    assert (record.tenant_id, record.intent, record.ok) == ("acme", "ap_invoice", True)
    assert record.models_tried == ["primary", "second"] and record.model_used == "second"
    assert record.attempts == 4 and record.retries == 2 and record.fell_back is True
    assert record.error_types == ["HttpError"] * 3


async def test_a_failed_call_is_logged_too(gateway, caplog):
    gateway.plan = {"primary": [HttpError(503)]}
    with pytest.raises(LLMAdapterError):
        await _adapter().chat_completion(MSGS)

    (record,) = _gateway_records(caplog)
    assert record.ok is False and record.model_used is None


async def test_the_log_never_contains_the_prompt_the_answer_or_a_key(gateway, caplog):
    gateway.plan = {"primary": [HttpError(500), "SECRET-ANSWER-TEXT"]}
    await _adapter().chat_completion(MSGS)

    everything = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    assert SECRET_PROMPT not in everything
    assert SECRET_KEY not in everything
    assert "SECRET-ANSWER-TEXT" not in everything
