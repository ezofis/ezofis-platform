"""Gateway slice 2: our own models in Burgr, pinning, the extra preferences, and answer checks (smart retry).

Everything Burgr documents is used as documented: private models come back as provider `private` with a key,
`workload.pin` is reused for its time to live, and the answer checks are Burgr's own list. No network.
"""
from __future__ import annotations

import json
import logging
import time
from types import SimpleNamespace

import pytest

from app.config import Settings
from app.llm import answer_check, burgr_route, gateway_context, private_models
from app.llm import adapter as adapter_module
from app.llm.adapter import LLMAdapter, LLMAdapterError
from app.llm.burgr_route import build_preferences, fingerprint
from tests.test_llm_gateway_adapter import FakeBurgr, HttpError, MSGS, _adapter, _pool, _response, gateway  # noqa: F401

K443 = "private/ezofis-canada-qwen3-5-4b"
K8443 = "private/ezofis-canada-qwen3-5-4b-port-8443"
K3060 = "private/ezofis-canada-qwen3-5-4b-gpu-box-3060-4k-context"
K9B = "private/ezofis-gpu-box-qwen3-5-9b"
URL443 = "https://ezofis-canada.tail115a9a.ts.net/v1"
URL8443 = "https://ezofis-canada.tail115a9a.ts.net:8443/v1"
URL9B = "https://gpu-box.tail115a9a.ts.net/v1"
BOX_KEYS = dict(gpu_box1_api_key="k-9b", gpu_box2_api_key="k-3060", gpu_box3_api_key="k-443", gpu_box4_api_key="k-8443")


def priv(key: str, model: str = "qwen3.5-4b") -> dict:
    return {"provider": "private", "model": model, "key": key, "name": key}


def cloud(model: str = "gpt-4.1-mini") -> dict:
    return {"provider": "openai", "model": model, "key": f"openai/{model}", "name": model}


@pytest.fixture(autouse=True)
def _clean():
    # Burgr hands out no pins while its prompt screen is on, so the screen is off unless a test turns it on.
    was_on = burgr_route.prompt_check_enabled()
    burgr_route.set_prompt_check(False)
    burgr_route.reset_pins()
    answer_check.STATS.update(checked=0, failed=0, escalated=0, reasons={})
    yield
    burgr_route.reset_pins()
    burgr_route.set_prompt_check(was_on)


@pytest.fixture
def boxes(monkeypatch, gateway):  # noqa: F811
    """Replace litellm: records each call's full kwargs; outcomes are scripted per api_base (or model for cloud)."""
    state = SimpleNamespace(calls=[], plan={})

    async def fake(**kwargs):
        state.calls.append(kwargs)
        slot = kwargs.get("api_base") or kwargs["model"]
        outcomes = state.plan.get(slot) or ["answer"]
        outcome = outcomes.pop(0) if len(outcomes) > 1 else outcomes[0]
        if isinstance(outcome, BaseException):
            raise outcome
        text, finish = outcome if isinstance(outcome, tuple) else (outcome, "stop")
        resp = _response(text)
        resp.choices[0].finish_reason = finish
        return resp

    monkeypatch.setattr(adapter_module.litellm, "acompletion", fake)
    state.gateway = gateway
    return state


# ------------------------------------------------------------------------------- the address book

def test_every_registered_box_has_a_url_a_model_and_a_key_setting_that_exists():
    entries = private_models.registry()
    assert set(entries) == {K443, K8443, K3060, K9B}
    for key, entry in entries.items():
        assert key.startswith("private/") and entry["api_base"].startswith("https://") and entry["model"]
        assert entry["api_key_setting"] in Settings.model_fields, entry["api_key_setting"]


def test_the_address_book_holds_no_secrets():
    text = (private_models._FILE).read_text()
    assert "api_key\":" not in text and "Bearer" not in text and "sk-" not in text


def test_thinking_is_switched_off_for_every_box():
    for entry in private_models.registry().values():
        assert entry["extra_body"] == {"chat_template_kwargs": {"enable_thinking": False}}


def test_a_known_entry_resolves_to_its_url_and_key_from_settings():
    settings = SimpleNamespace(gpu_box3_api_key="  k-443\r")
    target = private_models.resolve(priv(K443), settings)
    assert (target["api_base"], target["api_key"], target["model"], target["private_key"]) == (URL443, "k-443", "qwen3.5-4b", K443)
    assert target["extra_body"]["chat_template_kwargs"]["enable_thinking"] is False


def test_an_unknown_entry_is_ignored_not_guessed():
    assert private_models.resolve(priv("private/somebody-elses-model"), SimpleNamespace()) is None


def test_a_server_that_needs_no_key_still_gets_a_placeholder():
    assert private_models.resolve(priv(K443), SimpleNamespace(gpu_box3_api_key=None))["api_key"] == "not-needed"


@pytest.mark.parametrize("value,expected", [("off", "off"), ("allow", "allow"), ("only", "only"), (" ALLOW ", "allow"), ("alow", "off"), ("", "off")])
def test_private_mode_never_turns_on_by_typo(value, expected):
    assert private_models.mode(SimpleNamespace(burgr_private_models=value, burgr_private_only_tenants=""), None) == expected


def test_listed_tenants_always_stay_on_our_own_hardware():
    s = SimpleNamespace(burgr_private_models="off", burgr_private_only_tenants="Sovereign-1, other")
    assert private_models.mode(s, "sovereign-1") == "only" and private_models.mode(s, "acme") == "off"


# -------------------------------------------------------------------------------- preferences

NAMES = ["gpt-4.1-mini"]
MIX = {"quality": 1, "cost": 1, "speed": 1}


def test_allow_adds_our_models_to_the_ranking():
    prefs = build_preferences("balanced", MIX, NAMES, prompt_check=False, private="allow")
    assert prefs["include_private"] is True and "private_only" not in prefs and prefs["models"] == NAMES


def test_only_keeps_the_request_on_our_models_and_drops_the_cloud_lists():
    prefs = build_preferences("balanced", MIX, NAMES, prompt_check=False, private="only")
    assert prefs["private_only"] is True and "providers" not in prefs and "models" not in prefs


def test_off_sends_nothing_about_private_models():
    prefs = build_preferences("balanced", MIX, NAMES, prompt_check=False, private="off")
    assert "include_private" not in prefs and "private_only" not in prefs


def test_exclude_and_retirement_buffer_use_burgrs_names():
    prefs = build_preferences("cost", MIX, NAMES, prompt_check=False, exclude=["gpt-5-nano"], retirement_buffer_days=30)
    assert prefs["exclude"] == ["gpt-5-nano"] and prefs["retirement_buffer_days"] == 30


def test_unset_extras_are_not_sent():
    prefs = build_preferences("cost", MIX, NAMES, prompt_check=False, exclude=[], retirement_buffer_days=0)
    assert "exclude" not in prefs and "retirement_buffer_days" not in prefs


# ----------------------------------------------------------------------------------- fingerprint

def test_the_fingerprint_matches_burgrs_reference_rules():
    a = [{"role": "system", "content": "You extract  INVOICES 2024"}, {"role": "user", "content": "x"}]
    b = [{"role": "system", "content": "you extract invoices 2031"}, {"role": "user", "content": "completely different"}]
    assert fingerprint(a) == fingerprint(b) and len(fingerprint(a)) == 16


def test_no_system_prompt_means_no_fingerprint():
    assert fingerprint([{"role": "user", "content": "hi"}]) is None


def test_the_tool_step_and_tool_names_change_the_fingerprint():
    sysmsg = {"role": "system", "content": "agent"}
    tools = [{"type": "function", "function": {"name": "lookup"}}]
    first = fingerprint([sysmsg, {"role": "user", "content": "q"}], tools)
    after = fingerprint([sysmsg, {"role": "user", "content": "q"}, {"role": "tool", "content": "r"}], tools)
    assert first != after and first != fingerprint([sysmsg, {"role": "user", "content": "q"}])


# ---------------------------------------------------------------------- private models, end to end

def _route(chosen, fallback=(), pin=None):
    data = {"chosen": chosen, "fallback": list(fallback), "why": ["difficulty: easy"], "workload": {"id": "T1", "pinned": bool(pin)}}
    if pin:
        data["workload"]["pin"] = pin
    return data


async def test_private_off_sends_no_private_preference_and_ignores_private_answers(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", **BOX_KEYS)
    burgr = FakeBurgr(_route(priv(K443))).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary", "gpt-4.1-mini"))
    await _adapter().chat_completion(MSGS)

    assert "include_private" not in burgr.bodies[0]["preferences"]
    assert boxes.calls[0]["model"] == "primary"        # private routing is off: Burgr's private answer is ignored


async def test_allow_calls_the_box_with_its_key_and_thinking_off(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", **BOX_KEYS)
    burgr = FakeBurgr(_route(priv(K443), [priv(K9B, "qwen3.5-9b")])).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    out = await _adapter().chat_completion(MSGS)

    assert burgr.bodies[0]["preferences"]["include_private"] is True
    call = boxes.calls[0]
    assert (call["api_base"], call["api_key"], call["model"]) == (URL443, "k-443", "openai/qwen3.5-4b")
    assert call["extra_body"] == {"chat_template_kwargs": {"enable_thinking": False}}
    assert out["content"] == "answer"


async def test_a_busy_box_falls_over_to_the_next_one_in_burgrs_order(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", **BOX_KEYS)
    FakeBurgr(_route(priv(K443), [priv(K8443), priv(K9B, "qwen3.5-9b")])).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    boxes.plan = {URL443: [HttpError(503)], URL8443: ["from-8443"]}
    out = await _adapter().chat_completion(MSGS)

    assert out["content"] == "from-8443"
    assert [c["api_base"] for c in boxes.calls] == [URL443] * 3 + [URL8443]


async def test_two_boxes_with_the_same_model_name_are_both_kept(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", **BOX_KEYS)
    FakeBurgr(_route(priv(K443), [priv(K8443), priv(K3060)])).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    await _adapter().chat_completion(MSGS)

    assert [c["private_key"] for c in burgr_route.ranked_candidates.get()] == [K443, K8443, K3060]


async def test_the_cloud_backup_stays_reachable_behind_four_of_our_own_boxes(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", llm_attempts_per_model=1, **BOX_KEYS)
    FakeBurgr(_route(priv(K443), [priv(K8443), priv(K3060), priv(K9B, "qwen3.5-9b"), cloud()])).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary", "gpt-4.1-mini"))
    boxes.plan = {URL443: [HttpError(503)], URL8443: [HttpError(503)], "https://gpu-box-3060.tail115a9a.ts.net/v1": [HttpError(503)],
                  URL9B: [HttpError(503)], "gpt-4.1-mini": ["from-cloud"]}
    out = await _adapter().chat_completion(MSGS)

    assert out["content"] == "from-cloud"


async def test_listed_tenants_ask_burgr_for_private_only(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_only_tenants="sovereign-1", **BOX_KEYS)
    burgr = FakeBurgr(_route(priv(K443))).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    gateway_context.bind(tenant_id="sovereign-1", intent="ap")
    await _adapter().chat_completion(MSGS)

    prefs = burgr.bodies[0]["preferences"]
    assert prefs["private_only"] is True and "providers" not in prefs


async def test_an_unknown_private_model_is_never_called(boxes, monkeypatch):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", **BOX_KEYS)
    FakeBurgr(_route(priv("private/unregistered"))).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    await _adapter().chat_completion(MSGS)

    assert {c["model"] for c in boxes.calls} == {"primary"}


# ------------------------------------------------------------------------------------- pinning

def _pin(chosen, ttl=3600, recheck=0.0):
    return {"chosen": chosen, "fallback": [], "ttl_s": ttl, "recheck": recheck}


async def _ask(monkeypatch, boxes, behaviour, **settings):
    boxes.gateway.apply(burgr_api_key="b", burgr_private_models="allow", **BOX_KEYS, **settings)
    burgr = FakeBurgr(behaviour).install(monkeypatch)
    burgr_route.request_candidates.set(_pool("primary"))
    await _adapter().chat_completion(MSGS)
    return burgr


async def test_a_pin_from_burgr_skips_the_next_lookup(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443))))
    await _adapter().chat_completion(MSGS)

    assert len(burgr.bodies) == 1 and boxes.calls[1]["api_base"] == URL443
    assert burgr_route.last_decision()["status"] == "pinned"


async def test_the_recheck_share_still_asks_burgr(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443), recheck=1.0)))
    await _adapter().chat_completion(MSGS)

    assert len(burgr.bodies) == 2


async def test_an_expired_pin_asks_burgr_again(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443), ttl=0)))
    await _adapter().chat_completion(MSGS)

    assert len(burgr.bodies) == 2


async def test_an_old_pin_beats_the_default_when_burgr_is_down(boxes, monkeypatch):
    import httpx

    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443), ttl=0)))
    burgr.behaviour = httpx.ConnectError("down")
    await _adapter().chat_completion(MSGS)

    assert boxes.calls[1]["api_base"] == URL443 and burgr_route.last_decision()["pinned"] is True


async def test_burgr_unpinning_the_task_drops_the_pin(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443), ttl=0)))
    burgr.behaviour = _route(priv(K443))
    await _adapter().chat_completion(MSGS)
    await _adapter().chat_completion(MSGS)

    assert len(burgr.bodies) == 3


async def test_a_screened_request_never_uses_a_pin(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443))))
    burgr_route.set_prompt_check(True)
    try:
        await _adapter().chat_completion(MSGS)
    finally:
        burgr_route.set_prompt_check(False)

    assert len(burgr.bodies) == 2


async def test_pinning_can_be_switched_off(boxes, monkeypatch):
    burgr = await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443))), burgr_pin_enabled=False)
    await _adapter().chat_completion(MSGS)

    assert len(burgr.bodies) == 2


# ------------------------------------------------------------------------------- answer checks

def ok(text, finish="stop", lp=None, **check):
    return answer_check.judge(text, finish, lp, check)


def test_a_good_answer_passes():
    assert ok("INV-2041") == (True, [])


def test_each_documented_check_fires():
    assert ok("")[1] == ["empty"]
    assert ok("partial", finish="length")[1] == ["truncated"]
    assert ok("x", finish="content_filter")[1] == ["blocked"]
    assert ok("I'm sorry, I can't help with that.")[1] == ["refusal"]
    assert ok("not json", json_keys=["a"])[1] == ["not_json"]
    assert ok('{"a": 1}', json_keys=["a", "b"])[1] == ["missing_fields"]
    assert ok('{"a": ""}', json_keys=["a"])[1] == ["missing_fields"]
    assert ok("fine", validator=lambda t: (False, "too_short"))[1] == ["too_short"]


def test_json_in_a_code_fence_is_accepted():
    assert ok('```json\n{"a": 1}\n```', json_keys=["a"])[0] is True


def test_confidence_only_counts_when_the_provider_returned_probabilities():
    assert ok("fine", lp=-2.0, min_confidence=0.8)[1] == ["low_confidence"]
    assert ok("fine", lp=None, min_confidence=0.8)[0] is True


def test_a_crashing_validator_fails_the_answer_not_the_call():
    def boom(_):
        raise RuntimeError("x")

    assert ok("fine", validator=boom) == (False, ["validator"])


def _gw(boxes, mode, **extra):
    boxes.gateway.apply(llm_answer_check_mode=mode, **extra)
    burgr_route.request_candidates.set(_pool("primary", "second"))


async def test_without_check_nothing_is_judged(boxes):
    _gw(boxes, "enforce")
    out = await _adapter().chat_completion(MSGS)

    assert "quality" not in out and out["finish_reason"] == "stop" and answer_check.STATS["checked"] == 0


async def test_mode_off_ignores_check(boxes):
    _gw(boxes, "off")
    out = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"]})

    assert "quality" not in out


async def test_shadow_records_the_failure_and_changes_nothing(boxes):
    _gw(boxes, "shadow")
    boxes.plan = {"primary": ["not json"]}
    out = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"]})

    assert out["content"] == "not json" and len(boxes.calls) == 1
    assert out["quality"]["ok"] is False and out["quality"]["reasons"] == ["not_json"] and out["quality"]["would_escalate"] is True
    assert answer_check.STATS["failed"] == 1 and answer_check.STATS["reasons"] == {"not_json": 1}


async def test_enforce_retries_the_same_model_once_then_moves_on(boxes):
    _gw(boxes, "enforce")
    boxes.plan = {"primary": ["bad", "bad"], "second": ['{"a": 1}']}
    out = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"]})

    assert [c["model"] for c in boxes.calls] == ["primary", "primary", "second"]
    assert out["quality"]["ok"] is True and out["quality"]["attempts"] == 3 and out["quality"]["model"] == "second"


async def test_enforce_does_not_retry_a_truncated_answer_on_the_same_model(boxes):
    _gw(boxes, "enforce")
    boxes.plan = {"primary": [("cut off", "length")], "second": ["whole answer"]}
    out = await _adapter().chat_completion(MSGS, check={})

    assert [c["model"] for c in boxes.calls] == ["primary", "second"] and out["content"] == "whole answer"


async def test_enforce_never_makes_more_than_max_attempts_and_returns_the_best_effort(boxes):
    _gw(boxes, "enforce")
    boxes.plan = {"primary": ["bad"], "second": ["bad"]}
    out = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"], "max_attempts": 2})

    assert len(boxes.calls) == 2 and out["quality"]["ok"] is False


async def test_the_last_model_failing_its_checks_returns_the_answer_marked_not_ok(boxes):
    _gw(boxes, "enforce")
    burgr_route.request_candidates.set([])
    boxes.plan = {"primary": ["bad"]}
    out = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"], "max_attempts": 5})

    assert out["content"] == "bad" and out["quality"]["ok"] is False and len(boxes.calls) == 2


async def test_a_good_answer_is_counted_and_passes_in_every_mode(boxes):
    for mode in ("shadow", "enforce"):
        _gw(boxes, mode)
        out = await _adapter().chat_completion(MSGS, check={"min_chars": 3})
        assert out["quality"]["ok"] is True
    assert answer_check.STATS["checked"] == 2 and answer_check.STATS["failed"] == 0


# ----------------------------------------------------------------------------- Burgr's reports

def test_a_report_carries_only_the_fields_burgr_accepts():
    event = answer_check.report_event(
        fingerprint="abc", provider="private", model="qwen3.5-4b", ok=False, reasons=["not_json", "my own reason"],
        attempt=2, mode="shadow", finish_reason="weird", avg_logprob=-99.0, latency_ms=812.4,
    )
    assert set(event) == {"fingerprint", "provider", "model", "ok", "attempt", "mode", "escalated", "reasons", "finish_reason", "avg_logprob", "latency_ms"}
    assert event["reasons"] == ["not_json", "custom"] and event["finish_reason"] == "other"
    assert event["avg_logprob"] == -30.0 and event["escalated"] is True


async def test_reports_are_off_unless_switched_on(boxes, monkeypatch):
    sent = []

    async def fake_send(event, *, settings):
        sent.append(event)

    monkeypatch.setattr(answer_check, "send_report", fake_send)
    _gw(boxes, "shadow")
    await _adapter().chat_completion(MSGS, check={"min_chars": 1})
    assert sent == []

    _gw(boxes, "shadow", burgr_report_quality=True)
    await _adapter().chat_completion(MSGS, check={"min_chars": 1})
    import asyncio

    await asyncio.sleep(0)
    assert len(sent) == 1 and "content" not in json.dumps(sent[0]) and "answer" not in json.dumps(sent[0])


# ---------------------------------------------------------------------------------- the log

async def test_the_log_says_pinned_and_private_without_leaking_anything(boxes, monkeypatch):
    class Cap(logging.Handler):
        def __init__(self):
            super().__init__(logging.DEBUG)
            self.records = []

        def emit(self, record):
            self.records.append(record)

    cap, log = Cap(), logging.getLogger("orchestrator.llm")
    log.addHandler(cap)
    old = log.level
    log.setLevel(logging.DEBUG)
    try:
        await _ask(monkeypatch, boxes, _route(priv(K443), pin=_pin(priv(K443))))
        await _adapter().chat_completion(MSGS)
    finally:
        log.removeHandler(cap)
        log.setLevel(old)

    last = [r for r in cap.records if r.getMessage() == "llm_gateway_decision"][-1]
    assert last.private_mode == "allow" and last.burgr_pinned is True and last.models_tried == [K443]
    text = " ".join(f"{r.getMessage()} {r.__dict__}" for r in cap.records)
    assert "k-443" not in text and "CONFIDENTIAL" not in text


# ------------------------------------------------- thinking off for Qwen 3.5 on every route, not only Burgr's

THINKING_OFF = {"chat_template_kwargs": {"enable_thinking": False}}
SIDECAR_4B = "http://127.0.0.1:9002/v1"  # a Catalog model reached through the Tailscale sidecar (nonprod)


async def test_a_catalog_qwen_model_is_called_with_thinking_off(boxes):
    await _adapter().chat_completion(MSGS, model="qwen3.5-4b", api_base=SIDECAR_4B, api_key="k-sidecar")

    call = boxes.calls[0]
    assert (call["model"], call["api_base"]) == ("openai/qwen3.5-4b", SIDECAR_4B)
    assert call["extra_body"] == THINKING_OFF


async def test_a_cloud_model_gets_no_extra_settings(boxes):
    await _adapter().chat_completion(MSGS, model="azure/gpt-5.4-mini")

    assert "extra_body" not in boxes.calls[0]


async def test_a_qwen_fallback_after_a_failing_cloud_model_also_has_thinking_off(boxes):
    boxes.plan = {"primary": [HttpError(503)]}
    burgr_route.request_candidates.set(
        _pool("primary") + [{"model": "qwen3.5-9b", "api_base": "http://127.0.0.1:9001/v1", "api_key": "k", "api_version": None}]
    )
    out = await _adapter().chat_completion(MSGS)

    qwen_calls = [c for c in boxes.calls if c["model"] == "openai/qwen3.5-9b"]
    assert out["content"] == "answer" and qwen_calls
    assert all(c["extra_body"] == THINKING_OFF for c in qwen_calls)
    assert all("extra_body" not in c for c in boxes.calls if c["model"] == "primary")


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("qwen3.5-4b", THINKING_OFF),
        ("openai/qwen3.5-9b", THINKING_OFF),
        ("QWEN3.5-4B", THINKING_OFF),
        ("qwen2.5-7b", None),
        ("azure/gpt-5.4-mini", None),
        ("", None),
    ],
)
def test_default_extra_body_only_for_qwen_3_5(model, expected):
    assert private_models.default_extra_body(model) == expected


def test_each_call_gets_its_own_copy_of_the_default():
    first = private_models.default_extra_body("qwen3.5-4b")
    first["chat_template_kwargs"]["enable_thinking"] = True

    assert private_models.default_extra_body("qwen3.5-4b") == THINKING_OFF
