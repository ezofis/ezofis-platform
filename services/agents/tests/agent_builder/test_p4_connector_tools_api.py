"""P4-6 b, c draft routes, offline (in-memory repository, fake services): registry view, save with the tenant-data checks, delete, the testers, the
tenant switches, permissions. The live test of a web service goes through a FAKE transport here; nothing reaches a network."""
import copy
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytest.importorskip("cel_expr_python")

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import connector_tools_api, draft_api, formula_api  # noqa: E402
from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.store import draft_repo  # noqa: E402
from app.agent_builder.store.draft_repo import etag_of  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.net_support import PUBLIC, CANARY, FakeResolver, FakeSecrets, FakeTransport, make_services  # noqa: E402
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit  # noqa: E402
from tests.agent_builder.test_p4_http_tools import FX  # noqa: E402

TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}/agents/toy/draft"
H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}
ASK = {"name": "ask_approvals", "label": "Approvals", "description": "Ask the approvals agent.", "agent": "approvals", "inputs": [{"name": "amount", "type": "number"}],
       "input_map": {"amount": "{{amount}}"}}


class FakeDrafts:
    settings: dict = {}
    repo = None

    def __init__(self, repo):
        self.repo = repo

    async def head(self, agent_id):
        return self.repo.head

    async def get_setting(self, key):
        return FakeDrafts.settings.get(key)

    async def set_setting(self, agent_id, key, value, *, actor, actor_role):
        FakeDrafts.settings[key] = value

    async def save(self, agent_id, new_definition, *, expected_etag, actor, actor_role, section, note, publish, publish_issues=None, may_link=False):
        from app.agent_builder.definition.schema import content_hash

        head = self.repo.head
        if etag_of(head) != expected_etag:
            raise draft_repo.StaleEtagError(etag_of(head))
        v = {**head, "number": head["number"] + 1, "definition": new_definition, "content_hash": content_hash(new_definition), "state": "published", "note": note}
        self.repo.head = v
        self.repo.saved.append((section, note))
        return {"version": v, "outcome": "published" if publish and not publish_issues else "draft"}


@pytest.fixture
def api(monkeypatch):
    from app.agent_builder.definition.schema import content_hash

    FakeDrafts.settings = {}
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(draft_repo, "DraftRepository", FakeDrafts)
    repo = MemoryRepo(TENANT)
    vid = repo.add_agent_version(definition())
    aid = repo.versions[vid]["agent_id"]
    repo.add_agent_version(definition(agent="approvals"))
    doc = repo.versions[vid]["definition"]
    repo.head = {"id": vid, "agent_id": aid, "number": 1, "state": "published", "definition": doc, "content_hash": content_hash(doc), "meta": {}}
    repo.saved = []
    repo.agents[aid].update(name="Toy", kind="extract")
    for a in repo.agents.values():
        a.setdefault("name", a["slug"].title())
        a.setdefault("status", "active")

    async def find_agent_by_slug(slug):
        return next((a for a in repo.agents.values() if a["slug"] == slug), None)

    async def list_agents(status=None):
        return list(repo.agents.values())

    repo.find_agent_by_slug, repo.list_agents = find_agent_by_slug, list_agents
    app = FastAPI()
    for r in (run_api.router, draft_api.router, formula_api.router, connector_tools_api.router):
        app.include_router(r)

    async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    app.state.transport = FakeTransport()
    app.state.secrets = FakeSecrets()
    app.state.agent_builder_tool_services_factory = lambda request, r: make_services(app.state.transport, FakeResolver(), app.state.secrets)
    with TestClient(app) as c:
        c.repo, c.app_ = repo, app
        yield c


def etag(api) -> str:
    return api.get(BASE + "/tools", headers=H).json()["etag"]


def test_registry_lists_the_kinds_connectors_agents_and_switches(api):
    v = api.get(BASE + "/tools", headers=H).json()
    assert v["http"] == [] and v["agent"] == [] and v["settings"] == {"allow_insecure_http": False, "live_test_enabled": False}
    kinds = {o["kind"]: o["status"] for o in v["other_kinds"]}
    assert kinds == {"http": "available", "agent": "available", "mcp": "coming_soon"}
    assert v["editor"]["connectors"] == [{"name": "Rates API", "provider": "generic", "fields": ["apiKey"]}]  # names only, never a value
    assert CANARY not in json.dumps(v) and v["editor"]["agents"] == [{"slug": "approvals", "name": "Approvals", "published": True}]
    assert v["editor"]["limits"]["agent_depth"] == 3 and v["editor"]["methods"] == ["GET", "POST", "PUT", "PATCH"]


def test_save_checks_shape_secret_and_agent_and_stores_nothing_when_wrong(api):
    e = etag(api)
    put = lambda kind, name, tool, **kw: api.put(f"{BASE}/tools/{kind}/{name}", json={"tool": tool, "etag": e, **kw}, headers=H)  # noqa: E731
    r = put("http", "exchange_rate", {**FX, "allowed_hosts": ["10.0.0.1"]})
    assert r.status_code == 422 and "IP address" in json.dumps(r.json())
    r = put("http", "exchange_rate", {**FX, "auth": {"type": "bearer", "secret": {"connector": "Rates API", "field": "nope"}}})
    assert r.status_code == 422 and "no saved value 'nope'" in json.dumps(r.json())
    assert api.put(BASE + "/tools/http/exchange_rate", json={"tool": FX}, headers=H).status_code == 422  # ETag required
    assert api.put(BASE + "/tools/http/exchange_rate", json={"tool": FX, "etag": "v9-aaaa"}, headers=H).status_code == 409
    assert api.repo.saved == []
    r = put("http", "exchange_rate", FX, required=True)
    assert r.status_code == 200 and r.json()["live"] is True and r.json()["tool"]["name"] == "exchange_rate" and CANARY not in r.text
    stored = definition_from_dict(api.repo.head["definition"])
    assert stored.http_tools[0].auth.secret.connector == "Rates API" and stored.required_tools == ["exchange_rate"] and CANARY not in json.dumps(api.repo.head["definition"])
    assert api.repo.saved == [("http_tools", "Added web-service tool exchange_rate")]
    view = api.get(BASE + "/tools", headers=H).json()
    assert [t["name"] for t in view["http"]] == ["exchange_rate"] and view["http"][0]["required"] is True
    # rename keeps required; delete removes it from required_tools too; 404 for an unknown one
    r = api.put(BASE + "/tools/http/exchange_rate", json={"tool": {**FX, "name": "fx_rate"}, "etag": view["etag"]}, headers=H)
    assert r.status_code == 200 and definition_from_dict(api.repo.head["definition"]).required_tools == ["fx_rate"]
    assert api.delete(BASE + "/tools/http/nope", params={"etag": r.json()["etag"]}, headers=H).status_code == 404
    r = api.delete(BASE + "/tools/http/fx_rate", params={"etag": r.json()["etag"]}, headers=H)
    gone = definition_from_dict(api.repo.head["definition"])
    assert r.status_code == 200 and gone.http_tools is None and gone.required_tools == []
    # agent tools: unknown agent, then fine
    e = etag(api)
    r = put("agent", "ask_approvals", {**ASK, "agent": "nowhere"})
    assert r.status_code == 422 and "no agent 'nowhere'" in json.dumps(r.json())
    r = put("agent", "ask_approvals", ASK)
    assert r.status_code == 200 and definition_from_dict(api.repo.head["definition"]).agent_tools[0].agent == "approvals"
    assert api.get(BASE + "/tools", headers=H).json()["agent"][0]["name"] == "ask_approvals"
    assert api.repo.saved[-1] == ("agent_tools", "Added agent tool ask_approvals")


def test_a_circle_of_agents_is_refused_at_save(api):
    # "approvals" (published) asks "toy"; "toy" now tries to ask "approvals"
    approvals = next(v for v in api.repo.versions.values() if v["definition"]["agent"] == "approvals")
    approvals["definition"] = definition_from_dict({**approvals["definition"], "agent_tools": [{**ASK, "name": "ask_toy", "agent": "toy"}]}).to_dict()
    r = api.put(BASE + "/tools/agent/ask_approvals", json={"tool": ASK, "etag": etag(api)}, headers=H)
    assert r.status_code == 422 and "circle: toy -> approvals -> toy" in json.dumps(r.json()) and api.repo.saved == []


def test_http_tester_validates_previews_and_calls_the_real_endpoint_only_when_allowed(api):
    t = "/tools/http/test"
    bad = api.post(BASE + t, json={"tool": {**FX, "allowed_hosts": ["localhost"]}}, headers=H).json()
    assert bad["valid"] is False and "full domain name" in json.dumps(bad["issues"])
    nosecret = api.post(BASE + t, json={"tool": {**FX, "auth": {"type": "bearer", "secret": {"connector": "Other", "field": "k"}}}}, headers=H).json()
    assert nosecret["valid"] is False and nosecret["issues"][0]["path"].endswith("auth.secret")
    assert api.post(BASE + t, json={"tool": FX}, headers=H).json() == {"valid": True, "ran": False, "issues": [], "live_test_enabled": False}
    inputs = {"base": "USD", "quote": "EUR"}
    p = api.post(BASE + t, json={"tool": FX, "inputs": inputs}, headers=H).json()
    assert p["ran"] is False and p["preview"]["url"] == "https://api.rates.example.com/v1/latest/USD?to=EUR" and p["preview"]["secret"]["sent_as"] == "Authorization: Bearer ..."
    assert CANARY not in json.dumps(p) and api.app_.state.transport.requests == []
    # live: refused until the tenant's administrator switched it on
    blocked = api.post(BASE + t, json={"tool": FX, "inputs": inputs, "live": True}, headers=H).json()
    assert blocked["ran"] is False and blocked["blocked"] == "live_test_disabled" and api.app_.state.transport.requests == []
    assert api.put(BASE + "/tools/settings", json={"live_test_enabled": True}, headers=H).json() == {"allow_insecure_http": False, "live_test_enabled": True}
    live = api.post(BASE + t, json={"tool": FX, "inputs": inputs, "live": True}, headers=H).json()
    assert live["ran"] and live["ok"] and live["result"] == {"rate": 0.92} and CANARY not in json.dumps(live)
    sent = api.app_.state.transport.requests[0]
    assert sent.path_query == "/v1/latest/USD?to=EUR" and sent.ip == PUBLIC  # the tester is the run's code: same request, same checks
    wrong = api.post(BASE + t, json={"tool": FX, "inputs": {"base": "USD"}, "live": True}, headers=H).json()
    assert wrong["ok"] is False and "required" in wrong["error"]


def test_tenant_switches_need_manage_and_reading_needs_edit(api):
    assert api.get(BASE + "/tools/settings", headers=H).json() == {"allow_insecure_http": False, "live_test_enabled": False}
    r = api.put(BASE + "/tools/settings", json={"allow_insecure_http": True}, headers=H)
    assert r.json()["allow_insecure_http"] is True
    v = {**H, "X-Actor-Role": "viewer"}
    assert api.get(BASE + "/tools/settings", headers=v).status_code == 403
    assert api.put(BASE + "/tools/settings", json={"live_test_enabled": True}, headers=v).status_code == 403
    assert api.post(BASE + "/tools/http/test", json={"tool": FX}, headers=v).status_code == 403
    assert api.post(BASE + "/tools/agent/test", json={"tool": ASK}, headers=v).status_code == 403
    assert api.put(BASE + "/tools/http/x", json={"tool": FX, "etag": "v1-aa"}, headers=v).status_code == 403
    assert api.delete(BASE + "/tools/agent/x", params={"etag": "v1-aa"}, headers=v).status_code == 403
    other = BASE.replace(TENANT, "22222222-2222-2222-2222-222222222222")
    assert api.get(other + "/tools/settings", headers=H).status_code == 403
    assert api.get(BASE + "/tools/settings", headers={k: x for k, x in H.items() if k != "X-Gateway-Key"}).status_code == 401
    assert api.put(BASE + "/tools/settings", json={"bogus": True}, headers=H).status_code == 422


def test_agent_tester_previews_and_runs_through_the_same_code_as_a_run(api):
    t = "/tools/agent/test"
    bad = api.post(BASE + t, json={"tool": {**ASK, "agent": "nowhere"}}, headers=H).json()
    assert bad["valid"] is False and "no agent 'nowhere'" in bad["error"]
    assert api.post(BASE + t, json={"tool": ASK}, headers=H).json() == {"valid": True, "ran": False, "issues": []}
    p = api.post(BASE + t, json={"tool": ASK, "inputs": {"amount": 500}}, headers=H).json()
    assert p["ran"] is False and p["preview"] == {"agent": "approvals", "inputs": {"amount": 500.0}}
    runner, _ = make_runner(api.repo, [submit({"summary": "fine", "decision": "ok"}, tokens=(30, 5))])
    api.app_.state.agent_builder_runner_factory = lambda request, repo: runner
    r = api.post(BASE + t, json={"tool": ASK, "inputs": {"amount": 500}, "run": True}, headers=H).json()
    assert r["ran"] and r["ok"] and r["result"] == {"summary": "fine", "decision": "ok"} and r["tokens"] == {"in": 30, "out": 5} and r["child_status"] == "succeeded"
    assert r["explanation"] == ["Asked the Approvals agent: it answered"]
