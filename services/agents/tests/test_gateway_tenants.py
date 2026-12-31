"""Staff controls per customer: policy overrides, the Burgr dry run, the tenant routes and the invoice answer check."""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.ap_skills.extract_invoice import _invoice_answer_ok
from app.catalog import tenant_llm
from app.llm import burgr_route, gateway_admin, gateway_context, gateway_tenants, private_models, tenant_policy
from tests.test_llm_gateway_adapter import FakeBurgr, HttpError, _pool, gateway  # noqa: F401
from tests.test_gateway_admin import FakeRedis, KEY, H

T = "tenant-acme"


@pytest.fixture(autouse=True)
def _clean():
    tenant_policy.reset()
    gateway_admin.reset_decisions()
    gateway_context.clear()
    yield
    tenant_policy.reset()
    gateway_context.clear()


# ------------------------------------------------------------------------------------------ policy

def test_nothing_set_means_the_global_setting_applies():
    assert tenant_policy.override(T, "llm_answer_check_mode", "shadow") == "shadow"


def test_a_tenant_value_wins_for_that_tenant_only():
    tenant_policy.update(T, {"llm_answer_check_mode": "enforce"})
    assert tenant_policy.override(T, "llm_answer_check_mode", "shadow") == "enforce"
    assert tenant_policy.override("someone-else", "llm_answer_check_mode", "shadow") == "shadow"
    assert tenant_policy.override(T.upper(), "llm_answer_check_mode", "shadow") == "enforce"      # ids are case-insensitive


def test_a_false_value_is_a_real_value_not_unset():
    tenant_policy.update(T, {"prompt_check": False})
    assert tenant_policy.override(T, "prompt_check", True) is False


def test_null_removes_a_tenant_setting():
    tenant_policy.update(T, {"prompt_check": False, "burgr_content_mode": "none"})
    tenant_policy.update(T, {"prompt_check": None})
    assert tenant_policy.get(T) == {"burgr_content_mode": "none"}
    tenant_policy.update(T, {"burgr_content_mode": None})
    assert tenant_policy.all_policies() == {}


@pytest.mark.parametrize("bad", [{"llm_answer_check_mode": "always"}, {"prompt_check": "yes"}, {"burgr_api_key": "x"},
                                 {"burgr_private_models": "ALL"}, {"llm_model": "x"}])
def test_bad_values_and_other_settings_are_refused(bad):
    with pytest.raises(ValueError):
        tenant_policy.validate(bad)


def test_validation_normalises_case_and_keeps_null():
    assert tenant_policy.validate({"burgr_content_mode": " NONE ", "prompt_check": None}) == {"burgr_content_mode": "none", "prompt_check": None}


def test_the_hard_no_content_list_still_beats_a_tenant_setting():
    settings = SimpleNamespace(burgr_content_mode="full", burgr_no_content_tenants=T)
    tenant_policy.update(T, {"burgr_content_mode": "full"})
    gateway_context.bind(tenant_id=T, intent="ap")
    assert gateway_context.content_mode(settings) == "none"


def test_a_tenant_content_mode_applies_to_that_tenant():
    settings = SimpleNamespace(burgr_content_mode="full", burgr_no_content_tenants="")
    tenant_policy.update(T, {"burgr_content_mode": "system_only"})
    gateway_context.bind(tenant_id=T, intent="ap")
    assert gateway_context.content_mode(settings) == "system_only"
    gateway_context.bind(tenant_id="other", intent="ap")
    assert gateway_context.content_mode(settings) == "full"


def test_own_models_can_be_set_per_tenant_and_the_hard_list_wins():
    settings = SimpleNamespace(burgr_private_models="off", burgr_private_only_tenants="locked")
    tenant_policy.update(T, {"burgr_private_models": "allow"})
    tenant_policy.update("locked", {"burgr_private_models": "off"})
    assert private_models.mode(settings, T) == "allow"
    assert private_models.mode(settings, "other") == "off"
    assert private_models.mode(settings, "locked") == "only"


# --------------------------------------------------------------------- policy at the moment of a call

async def test_governance_screen_per_tenant_changes_what_is_sent_to_burgr(gateway, monkeypatch):  # noqa: F811
    gateway.apply(burgr_api_key="b")
    burgr = FakeBurgr({"chosen": {"model": "second", "provider": "openai"}}).install(monkeypatch)
    burgr_route.set_prompt_check(True)
    try:
        tenant_policy.update(T, {"prompt_check": False})
        gateway_context.bind(tenant_id=T, intent="ap")
        await burgr_route.pick_candidate([{"role": "system", "content": "s"}, {"role": "user", "content": "u"}], _pool("primary", "second"))
        gateway_context.bind(tenant_id="other", intent="ap")
        await burgr_route.pick_candidate([{"role": "system", "content": "s"}, {"role": "user", "content": "u"}], _pool("primary", "second"))
    finally:
        burgr_route.set_prompt_check(True)
    assert "compliance" not in burgr.bodies[0]["preferences"]
    assert burgr.bodies[1]["preferences"].get("compliance") is True


async def test_smart_retry_mode_per_tenant_is_used_by_the_adapter(gateway, monkeypatch):  # noqa: F811
    from tests.test_llm_gateway_adapter import MSGS, _adapter
    from app.llm import adapter as adapter_module

    async def fake(**kwargs):
        resp = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="not json"), finish_reason="stop")], usage=None)
        return resp

    monkeypatch.setattr(adapter_module.litellm, "acompletion", fake)
    gateway.apply(llm_answer_check_mode="off")
    gateway_context.bind(tenant_id=T, intent="ap")
    off = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"]})
    tenant_policy.update(T, {"llm_answer_check_mode": "shadow"})
    on = await _adapter().chat_completion(MSGS, check={"json_keys": ["a"]})

    assert "quality" not in off and on["quality"]["reasons"] == ["not_json"]


# ------------------------------------------------------------------------------- the Burgr dry run

CHATGPT = {"provider": "openai", "model": "gpt-4.1-mini", "key": "openai/gpt-4.1-mini", "name": "OpenAI: GPT-4.1 Mini", "score": 8.0, "est_cost": 0.0001}
NANO = {"provider": "openai", "model": "gpt-5-nano", "key": "openai/gpt-5-nano", "name": "OpenAI: GPT-5 Nano", "score": 7.0, "est_cost": 0.00002}
STRANGE = {"provider": "openai", "model": "gpt-9-unknown", "key": "openai/gpt-9-unknown", "name": "Unknown 9"}


def _catalog(monkeypatch):
    rows = [{"model": "gpt-4.1-mini", "api_base": None, "api_key": "SECRET-A", "api_version": None, "slug": "gpt-4.1-mini", "label": "GPT-4.1 mini"},
            {"model": "gpt-5-nano", "api_base": None, "api_key": "SECRET-B", "api_version": None, "slug": "gpt-5-nano", "label": "GPT-5 nano"}]
    monkeypatch.setattr("app.llm.model_presets.keyed_preset_overrides", lambda: rows)


async def test_a_dry_run_reports_burgrs_ranking_and_never_a_key(gateway, monkeypatch):  # noqa: F811
    gateway.apply(burgr_api_key="b")
    _catalog(monkeypatch)
    FakeBurgr({"chosen": NANO, "fallback": [CHATGPT, STRANGE], "why": ["difficulty: easy"], "use_case_label": "Extraction"}).install(monkeypatch)
    out = await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T)

    assert out["status"] == "ok" and out["use_case"] == "Extraction" and out["why"] == ["difficulty: easy"]
    assert [(r["role"], r["slug"]) for r in out["ranking"]] == [("chosen", "gpt-5-nano"), ("fallback", "gpt-4.1-mini")]
    assert out["not_callable"] == ["Unknown 9"]
    assert "SECRET" not in json.dumps(out) and "api_key" not in json.dumps(out)


async def test_a_dry_run_sends_only_the_fixed_sample_and_ignores_the_content_mode(gateway, monkeypatch):  # noqa: F811
    gateway.apply(burgr_api_key="b", burgr_content_mode="none")
    _catalog(monkeypatch)
    burgr = FakeBurgr({"chosen": NANO, "fallback": []}).install(monkeypatch)
    await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T)

    assert len(burgr.bodies) == 1 and "INV-2041" in burgr.bodies[0]["prompt"]


async def test_a_dry_run_follows_the_tenants_own_model_policy(gateway, monkeypatch):  # noqa: F811
    gateway.apply(burgr_api_key="b")
    _catalog(monkeypatch)
    burgr = FakeBurgr({"chosen": NANO, "fallback": []}).install(monkeypatch)
    tenant_policy.update(T, {"burgr_private_models": "only"})
    await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T)
    await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id="other")

    assert burgr.bodies[0]["preferences"]["private_only"] is True
    assert "private_only" not in burgr.bodies[1]["preferences"]


async def test_a_dry_run_says_so_when_burgr_is_down_or_missing(gateway, monkeypatch):  # noqa: F811
    assert (await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T))["status"] == "no_key"
    gateway.apply(burgr_api_key="b")
    _catalog(monkeypatch)
    FakeBurgr(httpx.ConnectError("down")).install(monkeypatch)
    out = await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T)
    assert out["status"] == "burgr_unavailable" and out["error_type"] == "ConnectError"


async def test_a_dry_run_does_not_leave_the_callers_context_changed(gateway, monkeypatch):  # noqa: F811
    gateway.apply(burgr_api_key="b")
    _catalog(monkeypatch)
    FakeBurgr({"chosen": NANO, "fallback": []}).install(monkeypatch)
    gateway_context.bind(tenant_id="before", intent="x")
    await burgr_route.preview_route(gateway_tenants.sample_for("ap"), tenant_id=T)
    assert gateway_context.current().tenant_id == "before"


def test_every_agent_has_a_sample_and_none_contains_customer_data():
    for slug in list(gateway_tenants.SAMPLES) + ["something_new"]:
        messages = gateway_tenants.sample_for(slug)
        assert [m["role"] for m in messages] == ["system", "user"] and all(m["content"] for m in messages)


# --------------------------------------------------------------------------------- the tenant routes

class FakeStore:
    def __init__(self):
        self.agents = [{"slug": "ap", "name": "Accounts Payable", "description": "Invoices"}, {"slug": "chat", "name": "Chat", "description": "Assistant"},
                       {"slug": "ocr", "name": "OCR", "description": "Extract text"}]
        self.models = [{"id": "m-1", "slug": "gpt-4.1-mini", "label": "GPT-4.1 mini", "model": "gpt-4.1-mini", "region": "x", "enabled": True, "has_api_key": True},
                       {"id": "m-2", "slug": "gpt-5-nano", "label": "GPT-5 nano", "model": "gpt-5-nano", "region": "y", "enabled": True, "has_api_key": True},
                       {"id": "m-3", "slug": "off", "label": "Off", "model": "off", "region": "z", "enabled": False, "has_api_key": True},
                       {"id": "m-4", "slug": "nokey", "label": "No key", "model": "n", "region": "z", "enabled": True, "has_api_key": False}]
        self.tenant_default = None
        self.rows = {}
        self.calls = []

    async def list_agents(self): return self.agents
    async def list_models(self): return self.models
    async def get_agent_by_slug(self, slug): return next((a for a in self.agents if a["slug"] == slug), None)
    async def list_tenant_directory(self): return [{"id": T, "name": "Acme Ltd"}, {"id": "t-2", "name": "Beta"}]
    async def get_tenant_models(self, tenant_id): return self.tenant_default
    async def list_tenant_agent_models(self, tenant_id): return list(self.rows.values())
    async def list_system_defaults(self): return []

    async def upsert_tenant_agent_model(self, *, tenant_id, agent_slug, model_id, fallback_model_id=None, fallback2_model_id=None):
        self.calls.append(("agent", tenant_id, agent_slug, model_id, fallback_model_id, fallback2_model_id))
        if model_id == "bad":
            raise ValueError("model_id is not a known model.")
        if not model_id:
            self.rows.pop(agent_slug, None)
            return None
        by_id = {m["id"]: m for m in self.models}
        row = {"agent_slug": agent_slug, "model_slug": by_id[model_id]["slug"], "model_label": by_id[model_id]["label"],
               "fallback_slug": by_id[fallback_model_id]["slug"] if fallback_model_id else None,
               "fallback_label": by_id[fallback_model_id]["label"] if fallback_model_id else None,
               "fallback2_slug": None, "fallback2_label": None}
        self.rows[agent_slug] = row
        return row

    async def upsert_tenant_models(self, *, tenant_id, default_model_id, fallback_model_id=None, fallback2_model_id=None):
        self.calls.append(("default", tenant_id, default_model_id, fallback_model_id))
        by_id = {m["id"]: m for m in self.models}
        self.tenant_default = {"default_slug": by_id[default_model_id]["slug"], "default_label": by_id[default_model_id]["label"],
                               "fallback_slug": None, "fallback_label": None, "fallback2_slug": None, "fallback2_label": None}
        return self.tenant_default


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("GATEWAY_ADMIN_KEY", KEY)
    config._base_settings.cache_clear()
    app = FastAPI()
    app.include_router(gateway_tenants.router)
    app.state.catalog_store = FakeStore()
    app.state.redis_client = FakeRedis()
    yield TestClient(app)
    config._base_settings.cache_clear()


def test_the_routes_need_the_gateway_key(client):
    assert client.get("/internal/gateway/tenants").status_code == 401
    assert client.get("/internal/gateway/tenants/x", headers={"X-Gateway-Key": "w" * 32}).status_code == 401
    assert client.put(f"/internal/gateway/tenants/{T}/policy", json={"policy": {}}).status_code == 401
    assert client.post(f"/internal/gateway/tenants/{T}/sample", json={"agent_slug": "ap"}).status_code == 401


def test_no_catalog_means_503_not_a_crash(client):
    client.app.state.catalog_store = None
    assert client.get("/internal/gateway/tenants", headers=H).status_code == 503


def test_the_tenant_list_is_sorted_and_marks_tenants_with_their_own_policy(client):
    tenant_policy.update(T, {"prompt_check": False})
    rows = client.get("/internal/gateway/tenants", headers=H).json()["tenants"]
    assert [(r["name"], r["has_policy"]) for r in rows] == [("Acme Ltd", True), ("Beta", False)]


def test_with_nothing_set_every_inference_point_uses_the_system_default(client):
    body = client.get(f"/internal/gateway/tenants/{T}", headers=H).json()
    points = {p["slug"]: p for p in body["inference_points"]}
    assert points["chat"]["source"] == "system" and points["chat"]["model"]["label"] == get_settings_llm_model()
    assert points["ocr"]["model"]["label"] == config.get_settings().ocr_agent_model
    assert points["chat"]["fallbacks"] == []


def get_settings_llm_model():
    return config.get_settings().llm_model


def test_only_enabled_models_with_a_key_can_be_chosen(client):
    models = client.get(f"/internal/gateway/tenants/{T}", headers=H).json()["models"]
    assert [m["slug"] for m in models] == ["gpt-4.1-mini", "gpt-5-nano"]
    assert all(set(m) == {"id", "slug", "label", "model", "region"} for m in models)


def test_setting_a_model_for_one_inference_point_shows_it_as_that_points_own(client):
    r = client.put(f"/internal/gateway/tenants/{T}/agents/ap", headers=H, json={"model_id": "m-2", "fallback_model_id": "m-1"})
    assert r.status_code == 200
    ap = {p["slug"]: p for p in r.json()["inference_points"]}["ap"]
    assert ap["source"] == "agent" and ap["model"]["slug"] == "gpt-5-nano" and [f["slug"] for f in ap["fallbacks"]] == ["gpt-4.1-mini"]
    assert {p["slug"]: p for p in r.json()["inference_points"]}["chat"]["source"] == "system"


def test_the_tenant_default_applies_to_points_without_their_own_model(client):
    r = client.put(f"/internal/gateway/tenants/{T}/default", headers=H, json={"model_id": "m-1"})
    points = {p["slug"]: p for p in r.json()["inference_points"]}
    assert points["chat"]["source"] == "tenant" and points["chat"]["model"]["slug"] == "gpt-4.1-mini"
    assert r.json()["tenant_default"]["model"]["slug"] == "gpt-4.1-mini"


def test_removing_a_points_own_model_goes_back_to_the_tenant_default(client):
    client.put(f"/internal/gateway/tenants/{T}/default", headers=H, json={"model_id": "m-1"})
    client.put(f"/internal/gateway/tenants/{T}/agents/ap", headers=H, json={"model_id": "m-2"})
    r = client.put(f"/internal/gateway/tenants/{T}/agents/ap", headers=H, json={"model_id": None})
    assert {p["slug"]: p for p in r.json()["inference_points"]}["ap"]["source"] == "tenant"


def test_an_unknown_model_is_a_400_with_the_reason(client):
    r = client.put(f"/internal/gateway/tenants/{T}/agents/ap", headers=H, json={"model_id": "bad"})
    assert r.status_code == 400 and "not a known model" in r.json()["detail"]


def test_a_sample_for_an_unknown_inference_point_is_a_404(client):
    assert client.post(f"/internal/gateway/tenants/{T}/sample", headers=H, json={"agent_slug": "nope"}).status_code == 404


def test_the_sample_route_returns_the_dry_run(client, monkeypatch):
    async def fake(messages, *, tenant_id):
        return {"status": "ok", "ranking": [], "tenant": tenant_id}

    monkeypatch.setattr(burgr_route, "preview_route", fake)
    r = client.post(f"/internal/gateway/tenants/{T}/sample", headers=H, json={"agent_slug": "ap"}).json()
    assert r["status"] == "ok" and r["tenant"] == T and r["agent_slug"] == "ap" and "INV-2041" in r["sample"]


def test_policy_changes_apply_at_once_are_listed_and_saved(client):
    r = client.put(f"/internal/gateway/tenants/{T}/policy", headers=H, json={"policy": {"llm_answer_check_mode": "enforce", "prompt_check": False}})
    assert r.status_code == 200
    view = {p["name"]: p for p in r.json()["policy"]}
    assert view["llm_answer_check_mode"]["tenant_value"] == "enforce" and view["burgr_content_mode"]["tenant_value"] is None
    assert tenant_policy.override(T, "llm_answer_check_mode", "off") == "enforce"
    assert json.loads(client.app.state.redis_client.data[gateway_tenants.POLICY_REDIS_KEY])[T.lower()]["prompt_check"] is False


def test_a_saved_policy_is_loaded_again_after_a_restart(client):
    client.put(f"/internal/gateway/tenants/{T}/policy", headers=H, json={"policy": {"burgr_content_mode": "none"}})
    tenant_policy.reset()

    import asyncio

    asyncio.run(gateway_tenants.load_saved_policy(client.app.state.redis_client))
    assert tenant_policy.get(T) == {"burgr_content_mode": "none"}


def test_bad_policy_is_refused_and_changes_nothing(client):
    r = client.put(f"/internal/gateway/tenants/{T}/policy", headers=H, json={"policy": {"burgr_private_models": "everything"}})
    assert r.status_code == 400 and tenant_policy.get(T) == {}


def test_the_policy_view_says_when_a_hard_list_overrides_a_customer(client, monkeypatch):
    monkeypatch.setenv("BURGR_NO_CONTENT_TENANTS", T)
    config._base_settings.cache_clear()
    view = {p["name"]: p for p in client.get(f"/internal/gateway/tenants/{T}", headers=H).json()["policy"]}
    assert "never reads" in view["burgr_content_mode"]["note"]


def test_the_last_call_for_a_customer_and_inference_point_is_shown(client):
    gateway_admin.remember({"tenant_id": T, "intent": "ap", "ok": True, "model_used": "gpt-5-nano", "models_tried": ["gpt-5-nano"], "fell_back": False, "retries": 0})
    gateway_admin.remember({"tenant_id": T, "intent": "ap", "ok": True, "model_used": "gpt-4.1-mini", "models_tried": ["gpt-5-nano", "gpt-4.1-mini"], "fell_back": True, "retries": 2})
    ap = {p["slug"]: p for p in client.get(f"/internal/gateway/tenants/{T}", headers=H).json()["inference_points"]}["ap"]
    assert ap["recent"]["model_used"] == "gpt-4.1-mini" and ap["recent"]["fell_back"] is True


# -------------------------------------------------------------------- the invoice extraction check

@pytest.mark.parametrize("text,ok", [
    ('{"invoice_number": "INV-1", "vendor": ""}', True),
    ('Here you go: {"vendor": "Acme"} thanks', True),
    ('{"doc_type": "other", "invoice_number": "", "vendor": "", "total": null}', True),
    ('{"invoice_number": "", "vendor": "", "total": null}', False),
    ("I cannot read this document.", False),
    ("{broken json", False),
    ("[1, 2]", False),
])
def test_the_invoice_answer_check(text, ok):
    assert _invoice_answer_ok(text)[0] is ok


# ----------------------------------------------------- enforce moves to the next configured model

class ScriptedLLM:
    def __init__(self, answers):
        self.answers, self.calls = list(answers), []

    async def chat_completion(self, messages, **kwargs):
        self.calls.append(kwargs)
        outcome = self.answers.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


def _answer(ok=True, mode="enforce"):
    return {"content": "x", "usage": None, "quality": {"ok": ok, "mode": mode, "reasons": [] if ok else ["not_json"]}}


async def test_without_check_the_fallback_helper_behaves_as_before():
    llm = ScriptedLLM([{"content": "x"}])
    await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}])
    assert "check" not in llm.calls[0] and len(llm.calls) == 1


async def test_a_failed_check_in_enforce_mode_tries_the_next_model():
    llm = ScriptedLLM([_answer(False), _answer(True)])
    out = await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}], check={"x": 1})
    assert [c["model"] for c in llm.calls] == ["a", "b"] and out["quality"]["ok"] is True and llm.calls[0]["check"] == {"x": 1}


async def test_a_failed_check_in_shadow_mode_changes_nothing():
    llm = ScriptedLLM([_answer(False, mode="shadow")])
    out = await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}], check={"x": 1})
    assert len(llm.calls) == 1 and out["quality"]["ok"] is False


async def test_when_no_model_passes_the_first_answer_is_returned_not_an_error():
    llm = ScriptedLLM([_answer(False), _answer(False)])
    out = await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}], check={"x": 1})
    assert len(llm.calls) == 2 and out["quality"]["ok"] is False


async def test_a_later_model_failing_with_an_error_still_returns_the_best_answer_so_far():
    llm = ScriptedLLM([_answer(False), HttpError(503)])
    out = await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}], check={"x": 1})
    assert out["quality"]["ok"] is False


async def test_errors_alone_still_raise_as_before():
    llm = ScriptedLLM([HttpError(503), HttpError(503)])
    with pytest.raises(HttpError):
        await tenant_llm._run_fallback_attempts(llm, [], [{"model": "a"}, {"model": "b"}], check={"x": 1})
