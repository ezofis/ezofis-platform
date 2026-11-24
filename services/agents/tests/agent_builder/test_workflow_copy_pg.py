"""Edit scope of an agent step on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): the own copy for a workflow, the shared agent
staying untouched, the copy's tables, "update available" and update-from-shared (a draft, never live), promote (Tenant Admin or staff only),
clone for another workflow, archive, audit rows, tenant isolation and the shared-agent guard."""
import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api, draft_api, workflow_copy_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.test_p4_draft_pg import A, B, SLUG, hdr, make_live, toy

pytestmark = needs_db
WF1, WF2 = "wf-one", "wf-two"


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
    for r in (run_api.router, catalog_api.router, draft_api.router, workflow_copy_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def root(t=A):
    return f"/internal/agent-builder/tenants/{t}"


async def make_copy(c, workflow=WF1, tenant=A, **kw):
    r = await c.post(f"{root(tenant)}/agents/{SLUG}/workflow-copies", json={"workflow_id": workflow}, headers=hdr(tenant, **kw))
    assert r.status_code == 200, r.text
    return r.json()


async def draft_view(c, slug, tenant=A, **kw):
    r = await c.get(f"{root(tenant)}/agents/{slug}/draft", headers=hdr(tenant, **kw))
    assert r.status_code == 200, r.text
    return r.json()


async def save_instructions(c, slug, text, tenant=A, **kw):
    view = await draft_view(c, slug, tenant, **kw)
    r = await c.put(f"{root(tenant)}/agents/{slug}/draft/sections/instructions", json={"value": text, "etag": view["etag"]}, headers=hdr(tenant, **kw))
    assert r.status_code == 200, r.text
    return r.json()


async def instructions(c, slug, tenant=A):
    r = await c.get(f"{root(tenant)}/agents/{slug}/draft/sections/instructions", headers=hdr(tenant))
    assert r.status_code == 200, r.text
    body = r.json()
    return (body.get("value") or body)["text"]


async def test_copy_is_an_own_agent_and_the_shared_agent_is_untouched(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    assert made["created"] is True
    assert made["base_slug"] == SLUG and made["copy_slug"].startswith(f"{SLUG}--")
    assert made["workflow_id"] == WF1 and made["update_available"] is False and made["copy_live_version"] == 1

    again = await make_copy(c)
    assert again["created"] is False and again["copy_slug"] == made["copy_slug"]

    await save_instructions(c, made["copy_slug"], "Only for workflow one.")
    assert await instructions(c, made["copy_slug"]) == "Only for workflow one."
    assert await instructions(c, SLUG) == "You qualify requests.\nBe brief."


async def test_list_filters_by_workflow(c, pool):
    await make_live(pool)
    one, two = await make_copy(c, WF1), await make_copy(c, WF2)
    assert one["copy_slug"] != two["copy_slug"]
    r = await c.get(f"{root()}/agents/{SLUG}/workflow-copies", headers=hdr())
    assert {x["workflow_id"] for x in r.json()["copies"]} == {WF1, WF2}
    r = await c.get(f"{root()}/agents/{SLUG}/workflow-copies", params={"workflow_id": WF2}, headers=hdr())
    assert [x["copy_slug"] for x in r.json()["copies"]] == [two["copy_slug"]]


async def test_the_copy_gets_its_own_tables_and_edits_do_not_travel(c, pool):
    base = await make_live(pool)
    repo = AgentBuilderRepository(pool, A)
    await repo.create_rulebook(base["agent_id"], name="rules", rows=[{"rule_key": "R1", "then_text": "shared"}])
    await repo.create_lookup_table(base["agent_id"], name="prices", key_columns=["sku"], rows=[{"sku": "A", "price": 1}])
    made = await make_copy(c)
    copy_id = (await repo.find_agent_by_slug(made["copy_slug"]))["id"]
    assert (await repo.get_active_rulebook(copy_id, "rules")) is not None
    assert len((await repo.list_lookup_rows(copy_id, "prices"))["rows"]) == 1
    await repo.create_lookup_table(copy_id, name="prices", key_columns=["sku"], rows=[{"sku": "A", "price": 2}, {"sku": "B", "price": 3}])
    assert len((await repo.list_lookup_rows(copy_id, "prices"))["rows"]) == 2
    assert len((await repo.list_lookup_rows(base["agent_id"], "prices"))["rows"]) == 1


async def test_update_available_then_update_from_shared_writes_a_draft_not_live(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    await save_instructions(c, made["copy_slug"], "Copy edit.")
    await save_instructions(c, SLUG, "Shared got better.")
    r = await c.get(f"{root()}/workflow-copies/{made['copy_slug']}", headers=hdr())
    assert r.json()["update_available"] is True and r.json()["shared_live_version"] == 2

    r = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/update-from-shared", headers=hdr())
    assert r.status_code == 200, r.text
    assert r.json()["outcome"] == "draft" and r.json()["update_available"] is False
    view = await draft_view(c, made["copy_slug"])
    assert view["live"]["number"] == 2  # the copy's own live version (its own edit) is still live; the update is a draft on top
    assert await instructions(c, made["copy_slug"]) == "Shared got better."  # the draft is the head the editor shows
    assert await instructions(c, SLUG) == "Shared got better."


async def test_promote_needs_manage_and_makes_a_new_live_shared_version(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    await save_instructions(c, made["copy_slug"], "Better for everyone.")
    denied = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/promote", json={}, headers=hdr(role="tenant_user", perms="view,edit"))
    assert denied.status_code == 403
    assert await instructions(c, SLUG) == "You qualify requests.\nBe brief."

    ok = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/promote", json={"note": "good"}, headers=hdr())
    assert ok.status_code == 200, ok.text
    assert ok.json()["shared_version"] == 2
    assert await instructions(c, SLUG) == "Better for everyone."
    staff = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/promote", json={}, headers=hdr(role="staff", actor="staff@example.com"))
    assert staff.status_code == 200, staff.text


async def test_edit_needs_the_edit_action_and_other_tenants_are_refused(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    no_edit = await c.post(f"{root()}/agents/{SLUG}/workflow-copies", json={"workflow_id": WF2}, headers=hdr(role="tenant_user", perms="view"))
    assert no_edit.status_code == 403
    other = await c.get(f"{root(A)}/workflow-copies/{made['copy_slug']}", headers=hdr(B, role="tenant_admin"))
    assert other.status_code == 403
    mine_only = await c.get(f"{root(B)}/workflow-copies/{made['copy_slug']}", headers=hdr(B, role="tenant_admin"))
    assert mine_only.status_code in (404, 503)


async def test_clone_for_another_workflow_and_archive(c, pool):
    await make_live(pool)
    made = await make_copy(c, WF1)
    await save_instructions(c, made["copy_slug"], "Tuned for one.")
    r = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/clone", json={"workflow_id": WF2}, headers=hdr())
    assert r.status_code == 200, r.text
    clone = r.json()
    assert clone["created"] is True and clone["workflow_id"] == WF2 and clone["base_slug"] == SLUG and clone["copy_slug"] != made["copy_slug"]
    assert await instructions(c, clone["copy_slug"]) == "Tuned for one."

    gone = await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/archive", json={"reason": "workflow deleted"}, headers=hdr())
    assert gone.status_code == 200 and gone.json()["state"] == "archived"
    listing = await c.get(f"{root()}/agents/{SLUG}/workflow-copies", params={"workflow_id": WF1}, headers=hdr())
    assert listing.json()["copies"] == []
    repo = AgentBuilderRepository(pool, A)
    assert (await repo.find_agent_by_slug(made["copy_slug"]))["status"] == "archived"
    again = await make_copy(c, WF1)
    assert again["created"] is True and again["copy_slug"] != made["copy_slug"]


async def test_every_change_is_audited(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/promote", json={}, headers=hdr(actor="boss@example.com"))
    await c.post(f"{root()}/workflow-copies/{made['copy_slug']}/archive", json={}, headers=hdr(actor="boss@example.com"))
    rows = await pool.fetch("SELECT action, actor, actor_role FROM agents.agent_edit_audit WHERE action LIKE 'copy_%' ORDER BY at")
    assert [r["action"] for r in rows] == ["copy_create", "copy_promote", "copy_archive"]
    assert rows[1]["actor"] == "boss@example.com" and rows[1]["actor_role"] == "tenant_admin"


async def test_shared_agents_installed_by_ezofis_are_edited_in_a_copy_when_the_guard_is_on(c, pool, monkeypatch):
    base = await make_live(pool)
    await pool.execute("UPDATE agents.agent SET created_by = 'staff-console' WHERE id = $1::uuid", base["agent_id"])
    view = await draft_view(c, SLUG)
    body = {"value": "Edited in place.", "etag": view["etag"]}
    path = f"{root()}/agents/{SLUG}/draft/sections/instructions"
    assert (await c.put(path, json=body, headers=hdr())).status_code == 200  # guard off: nothing changes

    monkeypatch.setattr(config._base_settings(), "agent_builder_shared_agents_read_only", True, raising=False)
    view = await draft_view(c, SLUG)
    body = {"value": "Edited again.", "etag": view["etag"]}
    refused = await c.put(path, json=body, headers=hdr())
    assert refused.status_code == 403 and refused.json()["detail"]["error"] == "shared_agent_edit_in_copy"
    assert (await c.put(path, json=body, headers=hdr(role="staff", actor="staff@example.com"))).status_code == 200

    made = await make_copy(c)  # a customer's own copy of it is theirs to edit
    await save_instructions(c, made["copy_slug"], "Mine.")


async def test_copies_are_not_offered_in_the_agent_picker(c, pool):
    await make_live(pool)
    made = await make_copy(c)
    listing = await c.get(f"{root()}/agents", headers=hdr())
    slugs = {a["slug"] for a in listing.json()["agents"]}
    assert SLUG in slugs and made["copy_slug"] not in slugs
    archived = await c.get(f"{root()}/agents", params={"status": "archived"}, headers=hdr())
    assert made["copy_slug"] not in {a["slug"] for a in archived.json()["agents"]}


async def test_deleting_a_workflow_archives_its_copies_only(c, pool):
    await make_live(pool)
    one, two = await make_copy(c, WF1), await make_copy(c, WF2)
    r = await c.post(f"{root()}/workflow-copies/archive-for-workflow", json={"workflow_id": WF1}, headers=hdr())
    assert r.status_code == 200 and r.json() == {"archived": 1}
    states = {x["workflow_id"] for x in (await c.get(f"{root()}/agents/{SLUG}/workflow-copies", headers=hdr())).json()["copies"]}
    assert states == {WF2}
    repo = AgentBuilderRepository(pool, A)
    assert (await repo.find_agent_by_slug(one["copy_slug"]))["status"] == "archived"
    assert (await repo.find_agent_by_slug(two["copy_slug"]))["status"] != "archived"
