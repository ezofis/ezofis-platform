"""BYO model endpoints (in-memory repo, real encryption, real router): authorization, masking, no key in any response / error /
log, partial updates, SSRF guard, test-connection, default handling. No database."""
import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder.byo import api as byo_api
from app.agent_builder.byo import service
from app.agent_builder.runner.model import ModelError
from tests.agent_builder.byo_support import GATEWAY_KEY, PLAIN_KEY, MemByoRepo, make_box

TENANT, OTHER = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
BASE = f"/internal/agent-builder/tenants/{TENANT}/byo-models"
GOOD = {"label": "Our Azure", "provider": "azure-openai", "endpoint": "https://acme.openai.azure.com", "deployment": "gpt5-prod",
        "api_version": "2025-01-01-preview", "api_style": "responses", "reasoning_effort": "low", "api_key": PLAIN_KEY}


def hdr(role="tenant_admin", tenant=TENANT, actor="admin@example.com", key=GATEWAY_KEY):
    h = {"X-Gateway-Key": key, "X-Actor-Role": role, "X-Actor": actor}
    if tenant:
        h["X-Tenant-Id"] = tenant
    return h


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "byo_allow_private_endpoints", False, raising=False)
    config.set_overrides({}) if hasattr(config, "set_overrides") else None
    box, rows = make_box(), {}
    app = FastAPI()
    app.include_router(byo_api.router)

    async def repo_for(request, tenant_id, actor=None):
        return MemByoRepo(tenant_id, box, rows)

    # keep the real authorization dependency: only the repo factory is replaced
    from fastapi import Depends, Request

    async def get_repo(request: Request, tenant_id: str, actor=Depends(byo_api.get_actor)):
        return MemByoRepo(tenant_id, box, rows)

    app.dependency_overrides[byo_api.get_repo] = get_repo
    c = TestClient(app)
    c.rows, c.box = rows, box
    return c


def create(c, **over):
    r = c.post(BASE, json={**GOOD, **over}, headers=hdr())
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------- authorization
def test_gateway_key_required_and_404_when_unset(env, monkeypatch):
    assert env.get(BASE, headers=hdr(key="x" * 32)).status_code == 401
    assert env.get(BASE, headers={k: v for k, v in hdr().items() if k != "X-Gateway-Key"}).status_code == 401
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", "", raising=False)
    assert env.get(BASE, headers=hdr()).status_code == 404


@pytest.mark.parametrize("h,status", [
    (hdr("tenant_admin"), 200),
    (hdr("staff", tenant=None), 200),                      # staff: any tenant, no tenant header needed
    (hdr("staff", tenant=OTHER), 200),
    (hdr("tenant_admin", tenant=OTHER), 403),              # admin of another tenant
    (hdr("tenant_admin", tenant=None), 403),               # admin without a tenant
    (hdr("viewer"), 403), (hdr(""), 403),                  # unknown / missing role
    (hdr("staff", actor=""), 403),                         # no actor recorded
])
def test_authorization_matrix_on_every_route(env, h, status):
    assert env.get(BASE, headers=h).status_code == status
    mid = "00000000-0000-0000-0000-000000000009"
    if status == 403:  # a forbidden caller cannot touch any route, including writes
        assert env.post(BASE, json=GOOD, headers=h).status_code == 403
        assert env.patch(f"{BASE}/{mid}", json={"label": "x"}, headers=h).status_code == 403
        assert env.put(f"{BASE}/{mid}/key", json={"api_key": PLAIN_KEY}, headers=h).status_code == 403
        assert env.delete(f"{BASE}/{mid}", headers=h).status_code == 403
        assert env.post(f"{BASE}/{mid}/default", headers=h).status_code == 403
        assert env.post(f"{BASE}/{mid}/test", headers=h).status_code == 403
    assert env.rows == {}


def test_tenant_admin_cannot_read_or_change_another_tenants_models(env):
    m = create(env)
    other_base = f"/internal/agent-builder/tenants/{OTHER}/byo-models"
    assert env.get(f"{other_base}/{m['id']}", headers=hdr("staff")).status_code == 404  # right id, wrong tenant scope
    assert env.get(other_base, headers=hdr("tenant_admin", tenant=TENANT)).status_code == 403


def test_staff_can_manage_any_tenant_and_actor_is_recorded(env):
    r = env.post(BASE, json=GOOD, headers=hdr("staff", tenant=None, actor="seth@example.com"))
    assert r.status_code == 201 and r.json()["created_by"] == "seth@example.com"


# ------------------------------------------------------- masking / no leaks
def test_responses_mask_the_key(env):
    m = create(env)
    assert m["has_key"] is True and m["key_hint"].endswith(PLAIN_KEY[-4:]) and PLAIN_KEY[:-4] not in m["key_hint"]
    for url in (BASE, f"{BASE}/{m['id']}"):
        text = env.get(url, headers=hdr()).text
        assert PLAIN_KEY not in text and "api_key_enc" not in text and "SUPERSECRET" not in text
    assert "api_key" not in m


def test_no_key_in_logs_or_error_bodies(env, caplog):
    caplog.set_level(logging.DEBUG)
    m = create(env)
    bodies = [
        env.post(BASE, json={**GOOD, "provider": "bogus"}, headers=hdr()).text,                 # validation error (FastAPI would echo input)
        env.post(BASE, json={**GOOD, "label": ""}, headers=hdr()).text,
        env.post(BASE, json={**GOOD, "unknown_field": 1}, headers=hdr()).text,
        env.post(BASE, json={**GOOD, "endpoint": "http://127.0.0.1/x"}, headers=hdr()).text,
        env.post(BASE, content=PLAIN_KEY, headers=hdr()).text,                                   # not JSON
        env.put(f"{BASE}/{m['id']}/key", json={"api_key": PLAIN_KEY + " space"}, headers=hdr()).text,
        env.put(f"{BASE}/{m['id']}/key", json={"api_key": PLAIN_KEY}, headers=hdr()).text,
        env.patch(f"{BASE}/{m['id']}", json={"endpoint": "https://other.example.com", "api_key": "short"}, headers=hdr()).text,
    ]
    assert all(PLAIN_KEY not in b and "SUPERSECRET" not in b for b in bodies)
    assert PLAIN_KEY not in caplog.text and "SUPERSECRET" not in caplog.text
    assert any("byo_model_created" in r.message for r in caplog.records)  # audit line exists, with no key


def test_stored_value_is_ciphertext(env):
    m = create(env)
    row = env.rows[m["id"]]
    assert PLAIN_KEY.encode() not in row["api_key_enc"] and row["api_key_kid"] == "v1"
    assert PLAIN_KEY not in repr(row.get("api_key_last4")) or len(row["api_key_last4"]) == 4


# --------------------------------------------------------------- validation
@pytest.mark.parametrize("endpoint", ["http://acme.example.com", "https://127.0.0.1/v1", "https://169.254.169.254/latest", "https://localhost/v1",
                                      "https://10.0.0.5", "https://[::1]/x", "https://user:pw@acme.example.com", "ftp://x.example.com", "https://svc.internal/v1",
                                      "https://acme.example.com/v1?x=1", "not a url"])
def test_endpoint_ssrf_guard(env, endpoint):
    assert env.post(BASE, json={**GOOD, "endpoint": endpoint}, headers=hdr()).status_code == 422


def test_private_endpoint_allowed_only_by_setting(env, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "byo_allow_private_endpoints", True, raising=False)
    assert env.post(BASE, json={**GOOD, "endpoint": "http://10.1.2.3:8000/v1", "provider": "openai-compatible"}, headers=hdr()).status_code == 201


def test_openai_compatible_and_duplicates_and_short_key(env):
    create(env, label="vLLM", provider="openai-compatible", endpoint="https://llm.acme.example.com/v1", deployment="qwen3-72b", api_style="chat", reasoning_effort=None)
    assert env.post(BASE, json={**GOOD, "label": "vLLM"}, headers=hdr()).status_code == 409
    assert env.post(BASE, json={**GOOD, "label": "n", "api_key": "short"}, headers=hdr()).status_code == 422
    assert env.post(BASE, json={k: v for k, v in GOOD.items() if k != "api_key"}, headers=hdr()).status_code == 422  # key required on create


# ------------------------------------------------------------------ updates
def test_update_without_resending_other_fields_or_key(env):
    m = create(env)
    r = env.patch(f"{BASE}/{m['id']}", json={"reasoning_effort": "high", "label": "Renamed"}, headers=hdr())
    assert r.status_code == 200
    j = r.json()
    assert (j["reasoning_effort"], j["label"], j["deployment"], j["endpoint"], j["has_key"]) == ("high", "Renamed", "gpt5-prod", GOOD["endpoint"], True)
    assert j["key_hint"].endswith(PLAIN_KEY[-4:])  # the stored key is untouched


def test_replace_only_the_key(env):
    m = create(env)
    new = "sk-new-AnotherSecretValue-9999"
    r = env.put(f"{BASE}/{m['id']}/key", json={"api_key": new}, headers=hdr())
    assert r.status_code == 200 and new not in r.text and r.json()["key_hint"].endswith("9999") and r.json()["label"] == GOOD["label"]
    assert env.rows[m["id"]]["api_key_enc"] is not None


def test_changing_endpoint_requires_resending_the_key(env):
    m = create(env)
    r = env.patch(f"{BASE}/{m['id']}", json={"endpoint": "https://attacker.example.com"}, headers=hdr())
    assert r.status_code == 422 and "api_key" in r.json()["detail"]
    assert env.get(f"{BASE}/{m['id']}", headers=hdr()).json()["endpoint"] == GOOD["endpoint"]
    ok = env.patch(f"{BASE}/{m['id']}", json={"endpoint": "https://new.example.com", "api_key": "sk-fresh-key-0000000"}, headers=hdr())
    assert ok.status_code == 200 and ok.json()["endpoint"] == "https://new.example.com"
    # an unchanged endpoint in the body is not a change
    assert env.patch(f"{BASE}/{m['id']}", json={"endpoint": "https://new.example.com", "deployment": "d2"}, headers=hdr()).status_code == 200


def test_clear_key_unsets_default(env):
    m = create(env)
    assert env.post(f"{BASE}/{m['id']}/default", headers=hdr()).json()["is_default"] is True
    j = env.patch(f"{BASE}/{m['id']}", json={"clear_key": True}, headers=hdr()).json()
    assert j["has_key"] is False and j["is_default"] is False and j["key_hint"] is None


def test_delete_and_404(env):
    m = create(env)
    assert env.delete(f"{BASE}/{m['id']}", headers=hdr()).status_code == 204
    assert env.delete(f"{BASE}/{m['id']}", headers=hdr()).status_code == 404
    assert env.get(f"{BASE}/not-a-uuid", headers=hdr()).status_code in (404,)


# ------------------------------------------------------------------ default
def test_one_default_per_tenant_and_rules(env):
    a, b = create(env, label="A"), create(env, label="B", api_key="sk-b-0123456789ab")
    assert env.post(f"{BASE}/{a['id']}/default", headers=hdr()).json()["is_default"]
    assert env.post(f"{BASE}/{b['id']}/default", headers=hdr()).json()["is_default"]
    states = {m["label"]: m["is_default"] for m in env.get(BASE, headers=hdr()).json()["models"]}
    assert states == {"A": False, "B": True}
    env.patch(f"{BASE}/{b['id']}", json={"enabled": False}, headers=hdr())
    assert not any(m["is_default"] for m in env.get(BASE, headers=hdr()).json()["models"])  # disabling drops the default
    assert env.post(f"{BASE}/{b['id']}/default", headers=hdr()).status_code == 409           # disabled cannot be default
    assert env.post(f"{BASE}/clear-default", headers=hdr()).status_code == 204


def test_create_with_make_default(env):
    assert create(env, make_default=True)["is_default"] is True


# -------------------------------------------------------------- test connection
class FakeClient:
    def __init__(self, exc=None):
        self.exc, self.seen = exc, None

    async def complete(self, request):
        if self.exc:
            raise self.exc
        return object()


async def test_connection_ok_and_records_result(env):
    m = create(env)
    repo = MemByoRepo(TENANT, env.box, env.rows)
    seen = []
    res = await service.test_connection(repo, m["id"], allow_private=True, client_factory=lambda r: (seen.append(r), FakeClient())[1])
    assert res["ok"] is True and res["error"] is None
    assert seen[0].primary.model == "azure/gpt5-prod" and seen[0].primary.api_key == PLAIN_KEY and seen[0].fallbacks == []
    assert env.rows[m["id"]]["last_test_ok"] is True


async def test_connection_error_is_redacted(env):
    m = create(env)
    repo = MemByoRepo(TENANT, env.box, env.rows)
    for exc in (ModelError(f"401 Unauthorized for key {PLAIN_KEY}", kind="auth"), RuntimeError(f"boom {PLAIN_KEY} boom")):
        res = await service.test_connection(repo, m["id"], allow_private=True, client_factory=lambda r, e=exc: FakeClient(e))
        assert res["ok"] is False and PLAIN_KEY not in res["error"] and "***" in res["error"]
    assert env.rows[m["id"]]["last_test_ok"] is False


async def test_connection_timeout_and_private_resolution(env, monkeypatch):
    import asyncio

    m = create(env)
    repo = MemByoRepo(TENANT, env.box, env.rows)

    class Slow:
        async def complete(self, request):
            await asyncio.sleep(5)

    res = await service.test_connection(repo, m["id"], allow_private=True, timeout_s=0.05, client_factory=lambda r: Slow())
    assert res["ok"] is False and "timed out" in res["error"]

    async def fake_getaddrinfo(self, host, port, **kw):
        return [(2, 1, 6, "", ("169.254.169.254", 0))]

    monkeypatch.setattr("asyncio.unix_events._UnixSelectorEventLoop.getaddrinfo", fake_getaddrinfo, raising=False)
    res = await service.test_connection(repo, m["id"], allow_private=False, client_factory=lambda r: FakeClient())
    assert res["ok"] is False and "private" in res["error"]


def test_endpoint_test_route_never_leaks(env, monkeypatch):
    m = create(env)

    async def fake(repo, model_id, **kw):
        return {"ok": False, "error": "x", "latency_ms": 1}

    monkeypatch.setattr(service, "test_connection", fake)
    r = env.post(f"{BASE}/{m['id']}/test", headers=hdr())
    assert r.status_code == 200 and r.json()["ok"] is False and PLAIN_KEY not in r.text


# ------------------------------------------------------- master key missing
def test_server_without_master_key_fails_closed(monkeypatch):
    """The real get_repo with no master key: creating / replacing a key answers 503 and never reaches SQL."""
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "byo_model_master_keys", None, raising=False)
    monkeypatch.setattr(config._base_settings(), "byo_model_active_key_id", None, raising=False)
    writes = []

    class Pool:
        async def fetch(self, *a, **k):
            return []

        async def fetchrow(self, *a, **k):
            return None

        async def execute(self, *a, **k):
            writes.append(a)

    class Pools:
        async def acquire(self, tenant_id):
            return Pool()

    from app.agent_builder.store.startup import TenantSchemaGate

    class NoopSchema:
        async def ensure(self, pool, **kw):
            return []

    app = FastAPI()
    app.include_router(byo_api.router)
    app.state.ap_tenant_pools = Pools()
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy", schema=NoopSchema())
    c = TestClient(app)
    r = c.post(BASE, json=GOOD, headers=hdr())
    assert r.status_code == 503 and PLAIN_KEY not in r.text and writes == []
    assert c.get(BASE, headers=hdr()).status_code == 200  # listing needs no key


# ------------------------------------------------------ is_reasoning_model flag
def test_reasoning_flag_create_update_and_null(env):
    m = create(env, deployment="prod-chat", is_reasoning_model=True)
    assert m["is_reasoning_model"] is True
    assert create(env, label="Other")["is_reasoning_model"] is None  # unset = guess from the name
    j = env.patch(f"{BASE}/{m['id']}", json={"is_reasoning_model": None}, headers=hdr()).json()
    assert j["is_reasoning_model"] is None and j["has_key"]
    assert env.patch(f"{BASE}/{m['id']}", json={"is_reasoning_model": False}, headers=hdr()).json()["is_reasoning_model"] is False
    assert env.post(BASE, json={**GOOD, "label": "bad", "is_reasoning_model": "yes"}, headers=hdr()).status_code == 422


def test_reasoning_flag_overrides_name_guess_in_capabilities(env):
    from app.agent_builder.byo.repo import ByoModelSecret

    def caps(dep, flag):
        return service.to_resolved(ByoModelSecret("i", "t", "l", "azure-openai", "https://x", "", dep, "chat", None, "k" * 20, flag)).capabilities

    assert caps("prod-chat", None).reasoning is False          # custom name, unknown: guessed non-reasoning
    assert caps("prod-chat", True).reasoning and not caps("prod-chat", True).temperature
    assert caps("gpt-5.4-nano", None).reasoning is True        # name guess
    assert caps("gpt-5.4-nano", False).reasoning is False and caps("gpt-5.4-nano", False).temperature  # tenant says no


async def test_connection_reports_reasoning_source_and_uses_more_tokens(env):
    m = create(env, deployment="prod-chat", is_reasoning_model=True)
    repo = MemByoRepo(TENANT, env.box, env.rows)
    seen = []

    class C:
        async def complete(self, request):
            seen.append(request.max_tokens)

    res = await service.test_connection(repo, m["id"], allow_private=True, client_factory=lambda r: C())
    assert res["reasoning_model"] is True and res["reasoning_source"] == "explicit" and seen == [256]
    n = create(env, label="n", deployment="x-model")
    res = await service.test_connection(repo, n["id"], allow_private=True, client_factory=lambda r: C())
    assert res["reasoning_model"] is False and res["reasoning_source"] == "guessed_from_name" and seen[-1] == 32
