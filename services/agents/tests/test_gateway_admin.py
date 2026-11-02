"""The internal staff routes of the AI gateway: key protection, validation, overrides and what is recorded."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.config import get_overrides, get_settings, set_overrides
from app.llm import burgr_route, gateway_admin

KEY = "k" * 32


class FakeRedis:
    def __init__(self):
        self.data = {}

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value):
        self.data[key] = value

    async def delete(self, key):
        self.data.pop(key, None)


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(gateway_admin.router)
    app.state.redis_client = FakeRedis()
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", KEY, raising=False)
    config._base_settings.cache_clear()
    monkeypatch.setenv("GATEWAY_ADMIN_KEY", KEY)
    config._base_settings.cache_clear()
    set_overrides({})
    gateway_admin.reset_decisions()
    was_goal, was_check = burgr_route.get_goal(), burgr_route.prompt_check_enabled()
    yield TestClient(app)
    set_overrides({})
    burgr_route.set_goal(was_goal)
    burgr_route.set_prompt_check(was_check)
    config._base_settings.cache_clear()


H = {"X-Gateway-Key": KEY}


def test_no_key_configured_means_404_not_open(monkeypatch):
    monkeypatch.delenv("GATEWAY_ADMIN_KEY", raising=False)
    config._base_settings.cache_clear()
    app = FastAPI()
    app.include_router(gateway_admin.router)
    assert TestClient(app).get("/internal/gateway/overview", headers=H).status_code == 404
    config._base_settings.cache_clear()


def test_a_short_key_is_treated_as_not_configured(monkeypatch):
    monkeypatch.setenv("GATEWAY_ADMIN_KEY", "short")
    config._base_settings.cache_clear()
    app = FastAPI()
    app.include_router(gateway_admin.router)
    assert TestClient(app).get("/internal/gateway/overview", headers={"X-Gateway-Key": "short"}).status_code == 404
    config._base_settings.cache_clear()


def test_wrong_or_missing_key_is_refused(client):
    assert client.get("/internal/gateway/overview").status_code == 401
    assert client.get("/internal/gateway/overview", headers={"X-Gateway-Key": "x" * 32}).status_code == 401
    assert client.get("/internal/gateway/decisions").status_code == 401
    assert client.put("/internal/gateway/settings", json={"settings": {}}).status_code == 401


def test_overview_lists_every_editable_field_with_its_current_value(client):
    body = client.get("/internal/gateway/overview", headers=H).json()
    names = {f["name"] for f in body["fields"]}
    assert names == set(gateway_admin.EDITABLE)
    assert all(not f["overridden"] for f in body["fields"])
    assert body["routing"]["goals"] == list(gateway_admin.GOALS)


def test_every_editable_field_exists_on_settings():
    assert set(gateway_admin.EDITABLE) <= set(config.Settings.model_fields)


def test_overview_never_contains_a_key_or_a_full_address_path(client):
    config._base_settings().gpu_box3_api_key = "SECRET-BOX-KEY"
    text = client.get("/internal/gateway/overview", headers=H).text
    assert "SECRET-BOX-KEY" not in text and KEY not in text
    assert any(b["has_key"] for b in client.get("/internal/gateway/overview", headers=H).json()["private_boxes"])
    config._base_settings().gpu_box3_api_key = None


def test_a_change_applies_at_once_and_is_marked_as_changed(client):
    r = client.put("/internal/gateway/settings", headers=H, json={"settings": {"llm_attempts_per_model": 2, "burgr_private_models": "allow"}})
    assert r.status_code == 200
    assert get_settings().llm_attempts_per_model == 2 and get_settings().burgr_private_models == "allow"
    fields = {f["name"]: f for f in r.json()["fields"]}
    assert fields["llm_attempts_per_model"]["overridden"] and not fields["llm_models_to_try"]["overridden"]


def test_a_change_is_saved_so_it_survives_a_restart(client):
    client.put("/internal/gateway/settings", headers=H, json={"settings": {"burgr_content_mode": "none"}})
    saved = client.app.state.redis_client.data[gateway_admin.REDIS_KEY]
    set_overrides({})
    assert get_settings().burgr_content_mode == "full"

    import asyncio

    asyncio.run(gateway_admin.load_saved(client.app.state.redis_client))
    assert get_settings().burgr_content_mode == "none" and '"burgr_content_mode"' in saved


@pytest.mark.parametrize("body", [
    {"burgr_private_models": "alow"}, {"llm_attempts_per_model": 0}, {"llm_attempts_per_model": 99}, {"llm_attempts_per_model": "x"},
    {"burgr_pin_enabled": "yes"}, {"burgr_timeout_seconds": 0}, {"gateway_admin_key": "x" * 40}, {"burgr_api_key": "x"}, {"llm_model": "x"},
])
def test_bad_or_forbidden_values_are_refused_and_change_nothing(client, body):
    r = client.put("/internal/gateway/settings", headers=H, json={"settings": body})
    assert r.status_code == 400 and get_overrides() == {}


def test_secrets_and_other_settings_cannot_be_changed_through_this_route(client):
    for name in ("burgr_api_key", "gateway_admin_key", "gpu_box1_api_key", "llm_api_key", "llm_model"):
        assert name not in gateway_admin.EDITABLE


def test_goal_and_prompt_screen_can_be_changed_and_are_saved(client):
    r = client.put("/internal/gateway/settings", headers=H, json={"routing": {"goal": "quality", "prompt_check": False}})
    assert r.status_code == 200
    assert burgr_route.get_goal() == "quality" and burgr_route.prompt_check_enabled() is False
    assert '"prompt_check": false' in client.app.state.redis_client.data[gateway_admin.REDIS_KEY]


def test_a_bad_goal_is_refused(client):
    assert client.put("/internal/gateway/settings", headers=H, json={"routing": {"goal": "cheapest"}}).status_code == 400


def test_reset_goes_back_to_the_environment_settings(client):
    client.put("/internal/gateway/settings", headers=H, json={"settings": {"llm_models_to_try": 6}})
    r = client.post("/internal/gateway/settings/reset", headers=H)
    assert r.status_code == 200 and get_settings().llm_models_to_try == 4 and gateway_admin.REDIS_KEY not in client.app.state.redis_client.data


def _rec(**kw):
    base = {"tenant_id": "acme", "intent": "ap", "ok": True, "model_used": "m1", "models_tried": ["m1"], "attempts": 1,
            "retries": 0, "fell_back": False, "burgr_status": "routed", "burgr_pinned": False, "total_ms": 100.0}
    base.update(kw)
    return base


def test_decisions_are_listed_newest_first_and_filterable(client):
    gateway_admin.remember(_rec(tenant_id="a", total_ms=1))
    gateway_admin.remember(_rec(tenant_id="b", ok=False, model_used=None, total_ms=2))
    gateway_admin.remember(_rec(tenant_id="a", fell_back=True, total_ms=3))
    rows = client.get("/internal/gateway/decisions", headers=H).json()["decisions"]
    assert [r["total_ms"] for r in rows] == [3, 2, 1]
    assert [r["total_ms"] for r in client.get("/internal/gateway/decisions?tenant=A", headers=H).json()["decisions"]] == [3, 1]
    assert [r["total_ms"] for r in client.get("/internal/gateway/decisions?only_problems=true", headers=H).json()["decisions"]] == [3, 2]


def test_only_the_latest_thousand_are_kept(client):
    for i in range(gateway_admin.MAX_DECISIONS + 5):
        gateway_admin.remember(_rec(total_ms=i))
    body = client.get("/internal/gateway/decisions?limit=5000", headers=H).json()
    assert body["kept"] == gateway_admin.MAX_DECISIONS and len(body["decisions"]) == gateway_admin.MAX_DECISIONS


def test_overview_summarises_the_recent_calls(client):
    for i in range(10):
        gateway_admin.remember(_rec(total_ms=float(i + 1), model_used="a" if i < 7 else "b", fell_back=(i == 9), ok=(i != 8)))
    stats = client.get("/internal/gateway/overview", headers=H).json()["stats"]
    assert stats["calls"] == 10 and stats["failed"] == 1 and stats["fell_back"] == 1
    assert stats["by_model"]["a"] == 7 and stats["p50_ms"] == 6.0


def test_a_record_holds_no_prompt_answer_or_key():
    gateway_admin.reset_decisions()
    gateway_admin.remember(_rec())
    assert set(gateway_admin._decisions[0]) <= {
        "ts", "tenant_id", "intent", "ok", "model_used", "models_tried", "attempts", "retries", "fell_back", "error_types",
        "burgr_status", "burgr_why", "content_mode", "private_mode", "burgr_pinned", "total_ms"}
