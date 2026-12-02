"""Agent releases on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): the staff route copies a published agent from the
EZOFIS tenant (A) into a client tenant (B) as published, under the fixed slug and name; a dry run writes nothing; a new source version
updates the client; and the client cannot change the released agent or read its instructions, while it can still list it, read its
master names and run it."""
import httpx
import pytest
from fastapi import FastAPI

pytest.importorskip("cel_expr_python")

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import catalog_api, draft_api, lifecycle_api, staff_setup, workflow_copy_api  # noqa: E402
from app.agent_builder.store import AgentBuilderRepository  # noqa: E402
from app.agent_builder.store.startup import TenantSchemaGate  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.test_p4_draft_pg import A, B, hdr, make_live, toy  # noqa: E402

pytestmark = needs_db
SOURCE_SLUG, SLUG = "toy-builder", "toy-released"
INSTALL = f"/internal/gateway/tenants/{B}/agent-builder/releases/install"


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


@pytest.fixture
async def c(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_save_requires_evaluation", False, raising=False)
    app = FastAPI()
    for r in (staff_setup.router, run_api.router, catalog_api.router, draft_api.router, workflow_copy_api.router, lifecycle_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def body(**over):
    return {"source_tenant_id": A, "source_slug": SOURCE_SLUG, "target_slug": SLUG, "name": "Toy (released)", "apply": True, **over}


async def install(c, **over):
    r = await c.post(INSTALL, json=body(**over), headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == 200, r.text
    return r.json()


async def released(c, pool):
    await make_live(pool, A, toy(agent=SOURCE_SLUG))
    return await install(c)


def client_path(rest=""):
    return f"/internal/agent-builder/tenants/{B}/agents/{SLUG}{rest}"


async def test_release_publishes_a_copy_in_the_client_and_the_source_is_untouched(c, pool):
    await make_live(pool, A, toy(agent=SOURCE_SLUG))
    dry = await install(c, apply=False)
    assert dry["state"] == "missing" and dry["action"] == "would_create"
    assert await AgentBuilderRepository(pool, B).find_agent_by_slug(SLUG) is None
    out = await install(c)
    assert out["action"] == "created" and out["published_version"] == 1 and out["issues"] == []
    repo = AgentBuilderRepository(pool, B)
    agent = await repo.find_agent_by_slug(SLUG)
    assert agent["name"] == "Toy (released)" and agent["owner"] == "ezofis" and agent["current_version_id"]
    v = await repo.get_version(str(agent["current_version_id"]))
    assert v["definition"]["agent"] == SLUG and v["meta"]["release"]["source_slug"] == SOURCE_SLUG and v["meta"]["release"]["source_tenant"] == A
    assert await AgentBuilderRepository(pool, A).find_agent_by_slug(SLUG) is None  # nothing written in the source tenant
    again = await install(c)
    assert again["state"] == "up_to_date" and again["action"] == "none"
    listed = (await c.get(f"/internal/gateway/tenants/{B}/agent-builder/releases", headers={"X-Gateway-Key": GATEWAY_KEY})).json()
    assert [(a["slug"], a["published_version"], a["matches_release"]) for a in listed["agents"]] == [(SLUG, 1, True)]


async def test_a_new_source_version_updates_the_client(c, pool):
    await released(c, pool)
    await make_live(pool, A, toy(agent=SOURCE_SLUG, instructions="You qualify requests.\nBe very brief."))
    out = await install(c)
    assert out["action"] == "updated" and out["published_version"] == 2 and out["released_version"] == 2


async def test_bad_requests_are_refused_with_a_code(c, pool):
    r = await c.post(INSTALL, json=body(source_slug="nope"), headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == 404 and r.json()["error"] == "source_agent_not_found"
    r = await c.post(INSTALL, json=body(target_slug="Not A Slug"), headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == 422
    r = await c.post(INSTALL, json=body())  # no gateway key
    assert r.status_code in (401, 403)


async def test_the_client_can_use_but_not_change_or_read_a_released_agent(c, pool):
    await released(c, pool)
    ok = [
        ("GET", f"/internal/agent-builder/tenants/{B}/agents", None),
        ("GET", client_path(), None),
        ("GET", client_path("/draft/sections/records"), None),  # the master forms dropdowns
    ]
    for method, path, payload in ok:
        r = await c.request(method, path, json=payload, headers=hdr(B))
        assert r.status_code == 200, (path, r.text)
    refused = [
        ("GET", client_path("/draft"), None),
        ("GET", client_path("/draft/sections/instructions"), None),
        ("PUT", client_path("/draft/sections/instructions"), {"value": "Changed.", "etag": "x"}),
        ("GET", client_path("/definition"), None),
        ("PATCH", client_path(), {"name": "Mine"}),
        ("POST", client_path("/archive"), {}),
        ("POST", client_path("/workflow-copies"), {"workflow_id": "wf-one"}),
    ]
    for method, path, payload in refused:
        r = await c.request(method, path, json=payload, headers=hdr(B))
        assert r.status_code == 403, (method, path, r.text)
        assert r.json()["detail"]["error"] == "released_agent_read_only"
    imp = await c.post(f"/internal/agent-builder/tenants/{B}/agents/import", json={"definition": toy(agent=SLUG)}, headers=hdr(B))
    assert imp.status_code == 403 and imp.json()["detail"]["error"] == "released_agent_read_only"
    staff = await c.get(client_path("/draft/sections/instructions"), headers=hdr(B, role="staff", actor="staff@example.com"))
    assert staff.status_code == 200  # staff pass


async def test_an_ordinary_agent_of_the_client_is_not_locked(c, pool):
    await make_live(pool, B, toy(agent="own-agent"))
    r = await c.get(f"/internal/agent-builder/tenants/{B}/agents/own-agent/draft/sections/instructions", headers=hdr(B))
    assert r.status_code == 200, r.text


async def test_the_current_release_is_recorded_in_the_source_tenant(c, pool):
    await make_live(pool, A, toy(agent=SOURCE_SLUG))
    current = f"/internal/gateway/tenants/{A}/agent-builder/releases/current"
    key = {"X-Gateway-Key": GATEWAY_KEY}
    assert (await c.get(current, headers=key)).json() == {"releases": []}
    r = await c.put(current, json={"source_slug": SOURCE_SLUG, "target_slug": SLUG, "name": "Toy (released)", "released_by": "staff@example.com"},
                    headers=key)
    assert r.status_code == 200, r.text
    assert (r.json()["version"], r.json()["name"]) == (1, "Toy (released)")
    got = (await c.get(current, headers=key)).json()["releases"]
    assert [(e["target_slug"], e["version"]) for e in got] == [(SLUG, 1)]
    bad = await c.put(current, json={"source_slug": "nope", "target_slug": SLUG}, headers=key)
    assert bad.status_code == 404 and bad.json()["error"] == "source_agent_not_found"


async def test_the_catalog_list_marks_a_released_agent_as_managed(c, pool):
    await released(c, pool)
    await make_live(pool, B, toy(agent="own-agent"))
    rows = {a["slug"]: a for a in (await c.get(f"/internal/agent-builder/tenants/{B}/agents", headers=hdr(B))).json()["agents"]}
    assert rows[SLUG]["managed"] is True and rows["own-agent"]["managed"] is False
    one = (await c.get(client_path(), headers=hdr(B))).json()
    assert one["managed"] is True
