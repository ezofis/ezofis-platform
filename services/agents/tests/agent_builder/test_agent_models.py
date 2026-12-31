"""One agent's own model: the order models are chosen in, who may change it, and the staff routes. No database and no real model."""
import json
import uuid

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import agent_model_api, agent_models
from app.agent_builder import api as run_api
from app.agent_builder.runner.model import ModelLookupUnavailable, ModelResolutionError, TenantDefaultResolver
from app.catalog.store import CatalogStore, agent_builder_model_key
from tests.agent_builder.byo_support import GATEWAY_KEY

T = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"
AP, COPY, CHAT = (f"00000000-0000-4000-8000-00000000000{n}" for n in (1, 2, 3))
MINI, NANO, OFF, NOKEY, QWEN = (f"00000000-0000-4000-8000-0000000000a{n}" for n in range(1, 6))
MODELS = {
    MINI: {"slug": "gpt-4.1-mini", "label": "GPT-4.1 mini", "model": "azure/gpt-4.1-mini", "enabled": True, "has_api_key": True},
    NANO: {"slug": "gpt-5-nano", "label": "GPT-5 nano", "model": "azure/gpt-5-nano", "enabled": True, "has_api_key": True},
    OFF: {"slug": "off", "label": "Off", "model": "azure/gpt-4.1", "enabled": False, "has_api_key": True},
    NOKEY: {"slug": "nokey", "label": "No key", "model": "azure/gpt-4.1", "enabled": True, "has_api_key": False},
    QWEN: {"slug": "qwen", "label": "Qwen", "model": "openai/qwen2.5-7b", "enabled": True, "has_api_key": True},
}


class Catalog:
    """The catalog store methods this feature uses; the lookup order is the one of CatalogStore.resolve_tenant_agent_llm_slugs."""

    def __init__(self):
        self.rows, self.tenant, self.fail = {}, None, False

    def put(self, key, model_id, fallback=None, tenant=T):
        self.rows[(tenant, key)] = {"agent_slug": key, "model_id": model_id, "model_slug": MODELS[model_id]["slug"],
                                    "model_label": MODELS[model_id]["label"], "fallback_slug": fallback, "fallback2_slug": None}

    async def list_models(self):
        return [{"id": k, **v} for k, v in MODELS.items()]

    async def get_tenant_models(self, tenant_id):
        return self.tenant

    async def get_system_default(self, agent_slug):
        return None

    async def list_tenant_agent_models(self, tenant_id):
        return [r for (t, _), r in self.rows.items() if t == tenant_id]

    async def get_tenant_agent_model(self, tenant_id, key):
        if self.fail:
            raise RuntimeError("database down")
        return self.rows.get((tenant_id, key))

    async def set_agent_builder_agent_model(self, *, tenant_id, agent_id, model_id):
        key = agent_builder_model_key(agent_id)
        if model_id is None:
            self.rows.pop((tenant_id, key), None)
            return None
        self.put(key, model_id, tenant=tenant_id)
        return self.rows[(tenant_id, key)]

    resolve_tenant_agent_llm_slugs = CatalogStore.resolve_tenant_agent_llm_slugs


class Tx:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False


class Pool:
    """agents.tenant_setting, agent_workflow_copy and the audit table, as far as this feature reads and writes them."""

    def __init__(self):
        self.settings, self.audit, self.links = {}, [], {COPY: AP}

    def acquire(self):
        pool = self

        class Ctx(Tx):
            async def __aenter__(self):
                return pool

        return Ctx()

    def transaction(self):
        return Tx()

    async def fetchrow(self, sql, *a):
        if "tenant_setting" in sql:
            return {"value": self.settings[a[1]]} if a[1] in self.settings else None
        assert "agent_workflow_copy" in sql
        base = self.links.get(a[1])
        return {"copy_agent_id": a[1], "base_agent_id": base} if base else None

    async def fetch(self, sql, *a):
        assert "agent_workflow_copy" in sql
        return [{"copy_agent_id": c, "base_agent_id": b} for c, b in self.links.items()]

    async def execute(self, sql, *a):
        if sql.startswith("DELETE FROM agents.tenant_setting"):
            self.settings.pop(a[1], None)
        elif "agent_lifecycle_audit" in sql:
            self.audit.append({"slug": a[2], "action": a[3], "actor": a[4], "before": json.loads(a[6]), "after": json.loads(a[7])})
        else:
            assert "INSERT INTO agents.tenant_setting" in sql
            self.settings[a[1]] = a[2]


class Repo:
    tenant_id = T

    def __init__(self):
        self._pool = Pool()
        self.agents = [{"id": AP, "slug": "ap-invoice", "name": "AP Invoice", "status": "active"},
                       {"id": COPY, "slug": "ap-invoice--1234", "name": "AP Invoice (this workflow)", "status": "active"},
                       {"id": CHAT, "slug": "chat", "name": "Chat", "status": "active"}]

    async def list_agents(self, **kw):
        return self.agents

    async def find_agent_by_slug(self, slug):
        return next((a for a in self.agents if a["slug"] == slug), None)


@pytest.fixture
def presets(monkeypatch):
    def overrides(slug):
        m = next((m for m in MODELS.values() if m["slug"] == slug and m["enabled"] and m["has_api_key"]), None)
        return {"model": m["model"], "api_base": "https://x", "api_key": "k"} if m else None

    monkeypatch.setattr("app.llm.model_presets.DEFAULT_PRESET_ID", "gpt-4.1-mini")
    monkeypatch.setattr("app.llm.model_presets.resolve_preset_overrides", overrides)
    monkeypatch.setattr("app.catalog.tenant_llm.resolve_preset_overrides", overrides)


def resolver(catalog, repo, **kw):
    return TenantDefaultResolver(catalog, agent_model_key=agent_models.model_key_lookup(catalog, repo), **kw)


# ----------------------------------------------------------------------------------------------------------------- which model runs
async def test_an_agent_with_its_own_model_uses_it_and_the_others_do_not(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put("agent-builder", MINI)
    catalog.put(agent_builder_model_key(AP), NANO)
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")).label == "tenant_default:gpt-5-nano"
    assert (await resolver(catalog, repo).resolve(T, "chat", "tenant_default")).label == "tenant_default:gpt-4.1-mini"
    assert (await resolver(catalog, repo).resolve(T, "deleted", "tenant_default")).label == "tenant_default:gpt-4.1-mini"


async def test_another_customers_choice_is_never_used(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put(agent_builder_model_key(AP), NANO, tenant=OTHER)
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")).label == "system_default:gpt-4.1-mini"


async def test_a_workflow_copy_follows_its_agent_until_it_has_its_own_model(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put("agent-builder", MINI)
    catalog.put(agent_builder_model_key(AP), NANO)
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice--1234", "tenant_default")).label == "tenant_default:gpt-5-nano"
    catalog.put(agent_builder_model_key(COPY), MINI)
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice--1234", "tenant_default")).label == "tenant_default:gpt-4.1-mini"


async def test_the_fallbacks_of_all_agents_stay_and_never_repeat_the_chosen_model(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put("agent-builder", MINI, fallback="gpt-5-nano")
    catalog.put(agent_builder_model_key(CHAT), MINI)
    catalog.put(agent_builder_model_key(AP), NANO)
    chat = await resolver(catalog, repo).resolve(T, "chat", "tenant_default")
    assert [f.model for f in chat.fallbacks] == ["azure/gpt-5-nano"]
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")).fallbacks == []


async def test_the_customers_own_model_still_wins(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put(agent_builder_model_key(AP), NANO)
    own = object()

    async def byo(tenant_id):
        return own

    assert await resolver(catalog, repo, byo_provider=byo).resolve(T, "ap-invoice", "tenant_default") is own


async def test_a_failed_lookup_or_a_switched_off_model_never_runs_another_model(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put("agent-builder", MINI)
    catalog.put(agent_builder_model_key(AP), OFF)
    with pytest.raises(ModelResolutionError, match="switched off or has no API key"):
        await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")
    catalog.fail = True
    with pytest.raises(ModelLookupUnavailable) as ei:
        await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")
    assert "database down" not in str(ei.value)


async def test_a_catalog_model_that_was_deleted_leaves_the_agent_on_the_default(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put("agent-builder", MINI)
    catalog.rows[(T, agent_builder_model_key(AP))] = {"agent_slug": "x", "model_id": None, "model_slug": None}
    assert (await resolver(catalog, repo).resolve(T, "ap-invoice", "tenant_default")).label == "tenant_default:gpt-4.1-mini"


# ------------------------------------------------------------------------------------------------------------------------- the routes
@pytest.fixture
def app(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", "", raising=False)

    async def no_own_model(repo):
        return None

    monkeypatch.setattr(agent_model_api, "own_model_label", no_own_model)
    app = FastAPI()
    app.include_router(agent_model_api.router)
    app.include_router(agent_model_api.staff_router)
    app.state.catalog_store, app.state.repo = Catalog(), Repo()
    app.state.catalog_store.put("agent-builder", MINI)

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return app.state.repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    app.dependency_overrides[agent_model_api.staff_repo] = lambda: app.state.repo
    return app


@pytest.fixture
def client(app):
    return TestClient(app)


URL = f"/internal/agent-builder/tenants/{T}/agents/ap-invoice/model"
STAFF = f"/internal/gateway/tenants/{T}/agent-builder"
KEY = {"X-Gateway-Key": GATEWAY_KEY}


def user(perms="view", admin=False, tenant=T):
    h = {**KEY, "X-Actor-Role": "tenant_user", "X-Actor": "someone@example.com", "X-Tenant-Id": tenant, "X-Actor-Perms": perms}
    return {**h, "X-Actor-Tenant-Admin": "true"} if admin else h


ADMIN = user("view,manage", admin=True)


def allow(client, *ids):
    r = client.put(f"{STAFF}/allowed-models", headers=KEY, json={"model_ids": list(ids)})
    assert r.status_code == 200, r.text
    return r.json()


def test_until_staff_open_models_an_administrator_can_change_nothing(client, app):
    seen = client.get(URL, headers=ADMIN).json()
    assert seen["can_change"] is False and seen["choices"] == [] and seen["effective"]["source"] == "agent_builder"
    for body in ({"model_id": NANO}, {"model_id": None}):
        r = client.put(URL, headers=ADMIN, json=body)
        assert r.status_code == 409 and r.json()["detail"]["error"] == "models_not_open"
    assert len(app.state.catalog_store.rows) == 1


def test_an_administrator_chooses_an_allowed_model_and_goes_back_to_the_default(client, app):
    allow(client, NANO)
    r = client.put(URL, headers=ADMIN, json={"model_id": NANO})
    assert r.status_code == 200
    assert r.json() == {"slug": "ap-invoice", "chosen": {"id": NANO, "slug": "gpt-5-nano", "label": "GPT-5 nano"},
                        "effective": {"source": "agent", "slug": "gpt-5-nano", "label": "GPT-5 nano"},
                        "default": {"source": "agent_builder", "slug": "gpt-4.1-mini", "label": "GPT-4.1 mini"},
                        "can_change": True, "choices": [{"id": NANO, "slug": "gpt-5-nano", "label": "GPT-5 nano"}]}
    assert client.put(URL, headers=ADMIN, json={"model_id": MINI}).status_code == 422  # usable, but not opened for this account
    back = client.put(URL, headers=ADMIN, json={"model_id": None}).json()
    assert back["chosen"] is None and back["effective"]["source"] == "agent_builder"
    assert [(a["action"], a["actor"], a["before"], a["after"]) for a in app.state.repo._pool.audit] == [
        ("model", "someone@example.com", {"model": None}, {"model": "gpt-5-nano"}),
        ("model", "someone@example.com", {"model": "gpt-5-nano"}, {"model": None})]


def test_the_default_of_a_workflow_copy_is_the_model_of_its_agent(client, app):
    allow(client, NANO, MINI)
    app.state.catalog_store.put(agent_builder_model_key(AP), NANO)
    seen = client.put(URL.replace("ap-invoice", "ap-invoice--1234"), headers=ADMIN, json={"model_id": MINI}).json()
    assert seen["effective"]["source"] == "agent" and seen["default"] == {"source": "shared_agent", "slug": "gpt-5-nano", "label": "GPT-5 nano"}


def test_only_an_administrator_with_manage_may_change_it_and_others_only_read(client):
    allow(client, NANO)
    for headers in (user("view"), user("view,manage"), user("view", admin=True)):
        assert client.put(URL, headers=headers, json={"model_id": NANO}).status_code == 403
        seen = client.get(URL, headers=headers).json()
        assert seen["can_change"] is False and seen["choices"] == [] and seen["effective"]["label"] == "GPT-4.1 mini"
    assert client.get(URL, headers=user("edit")).status_code == 403
    assert client.get(URL, headers=user("view,manage", admin=True, tenant=OTHER)).status_code == 403
    assert client.get(URL, headers={**KEY, "X-Actor-Role": "workflow_engine", "X-Actor": "e", "X-Tenant-Id": T}).status_code == 403


def test_staff_inside_an_account_may_choose_any_usable_model(client):
    staff = {**KEY, "X-Actor-Role": "staff", "X-Actor": "staff@example.com"}
    assert [m["id"] for m in client.get(URL, headers=staff).json()["choices"]] == [MINI, NANO]
    assert client.put(URL, headers=staff, json={"model_id": NANO}).status_code == 200


@pytest.mark.parametrize("body", [{}, {"model_id": "gpt-5-nano"}, {"model_id": NANO, "x": 1}, []])
def test_a_wrong_body_is_refused_and_removes_nothing(client, app, body):
    allow(client, NANO)
    app.state.catalog_store.put(agent_builder_model_key(AP), NANO)
    assert client.put(URL, headers=ADMIN, json=body).status_code == 422
    assert client.put(f"{STAFF}/agent-models/ap-invoice", headers=KEY, json=body).status_code == 422
    assert client.get(URL, headers=ADMIN).json()["effective"]["source"] == "agent"


def test_an_unknown_agent_is_404_and_no_catalog_is_503(client, app):
    assert client.get(URL.replace("ap-invoice", "nope"), headers=ADMIN).status_code == 404
    assert client.put(f"{STAFF}/agent-models/nope", headers=KEY, json={"model_id": None}).status_code == 404
    app.state.catalog_store = None
    assert client.get(URL, headers=ADMIN).status_code == 503


# --------------------------------------------------------------------------------------------------------------------- staff routes
def test_the_staff_routes_need_the_gateway_key(client):
    assert client.get(f"{STAFF}/agent-models").status_code == 401
    assert client.put(f"{STAFF}/agent-models/ap-invoice", json={"model_id": None}).status_code == 401
    assert client.put(f"{STAFF}/allowed-models", json={"model_ids": []}).status_code == 401


def test_staff_see_every_agent_and_only_models_an_agent_can_run_on(client):
    body = client.put(f"{STAFF}/agent-models/ap-invoice", headers=KEY, json={"model_id": NANO}).json()
    assert [m["id"] for m in body["models"]] == [MINI, NANO]  # not switched off, with a key, and able to call tools
    agents = {a["slug"]: a for a in body["agents"]}
    assert agents["ap-invoice"]["effective"]["source"] == "agent" and agents["ap-invoice"]["copy_of"] is None
    copy = agents["ap-invoice--1234"]
    assert copy["copy_of"] == "ap-invoice" and copy["chosen"] is None and copy["effective"] == {"source": "shared_agent", "slug": "gpt-5-nano", "label": "GPT-5 nano"}
    assert agents["chat"]["effective"]["source"] == "agent_builder"
    for bad in (OFF, NOKEY, QWEN, str(uuid.uuid4())):
        assert client.put(f"{STAFF}/agent-models/ap-invoice", headers=KEY, json={"model_id": bad}).status_code == 422
        assert client.put(f"{STAFF}/allowed-models", headers=KEY, json={"model_ids": [bad]}).status_code == 422


def test_the_allowed_list_drops_models_that_stopped_working_and_can_be_emptied(client, app, monkeypatch):
    assert allow(client, NANO, MINI, NANO)["allowed_model_ids"] == [MINI, NANO]
    monkeypatch.setitem(MODELS, NANO, {**MODELS[NANO], "enabled": False})
    assert [m["id"] for m in client.get(URL, headers=ADMIN).json()["choices"]] == [MINI]
    assert allow(client)["allowed_model_ids"] == [] and app.state.repo._pool.settings == {}


async def test_the_overview_names_the_customers_own_model_and_the_defaults(presets):
    catalog, repo = Catalog(), Repo()
    catalog.put(agent_builder_model_key(AP), NANO)
    own = await agent_models.ModelOverview.load(catalog, repo, T, "Our Azure")
    assert own.effective(AP) == {"source": "own_model", "slug": None, "label": "Our Azure"}
    assert (await agent_models.ModelOverview.load(catalog, repo, T, None)).effective(CHAT)["source"] == "system"
    catalog.tenant = {"default_slug": "gpt-5-nano", "default_label": "GPT-5 nano"}
    assert (await agent_models.ModelOverview.load(catalog, repo, T, None)).effective(CHAT)["source"] == "customer"


# ------------------------------------------------------------------------------------------------- the contract and the catalog store
def _fixture(name):
    from pathlib import Path

    return json.loads((Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "agent-model" / name).read_text(encoding="utf-8"))


def test_the_answers_are_the_documented_ones(client):
    allow(client, NANO)
    staff = client.put(f"{STAFF}/agent-models/ap-invoice", headers=KEY, json={"model_id": NANO}).json()
    assert staff == _fixture("staff.agent-models.json")
    assert client.get(URL, headers=ADMIN).json() == _fixture("agent-model.get.json")


async def test_the_store_keeps_an_agents_model_apart_from_the_catalog_agents():
    from tests.fakes import FakeDBPool

    db = FakeDBPool()
    store = CatalogStore(db)
    model = await store.create_model(slug="m-one", label="One", model="azure/gpt-4.1", api_base="https://x", api_key="k-secret-key")
    row = await store.set_agent_builder_agent_model(tenant_id=T, agent_id=AP, model_id=model["id"])
    assert row["agent_slug"] == f"agent-builder:{AP}" and row["model_slug"] == "m-one"
    assert (await store.resolve_tenant_agent_llm_slugs(T, agent_builder_model_key(AP)))["default_slug"] == "m-one"
    assert (await store.resolve_tenant_agent_llm_slugs(T, "agent-builder"))["default_slug"] is None
    with pytest.raises(ValueError):
        await store.set_agent_builder_agent_model(tenant_id=T, agent_id=AP, model_id=str(uuid.uuid4()))
    with pytest.raises(ValueError):
        await store.set_agent_builder_agent_model(tenant_id=T, agent_id="not-an-id", model_id=model["id"])
    assert await store.set_agent_builder_agent_model(tenant_id=T, agent_id=AP, model_id=None) is None
    assert await store.get_tenant_agent_model(T, agent_builder_model_key(AP)) is None
