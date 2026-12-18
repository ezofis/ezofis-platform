"""P4-0 draft / save control plane on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): ETag concurrency, validation,
Save = live version, evaluation gate keeps a draft, history, diff, rollback, audit rows, permissions, tenant isolation, contract fixtures."""
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api, draft_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import definition

pytestmark = needs_db
A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "draft"
SLUG = "toy"


def hdr(tenant=A, role="tenant_admin", perms=None, actor="admin@example.com"):
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": actor, "X-Tenant-Id": tenant}
    if perms is not None:
        h["X-Actor-Perms"] = perms
    return h


def base(t=A):
    return f"/internal/agent-builder/tenants/{t}/agents/{SLUG}/draft"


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
    for r in (run_api.router, catalog_api.router, draft_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def toy(**over):
    d = definition(
        instructions="You qualify requests.\nBe brief.",
        tools=["submit_output", "load_skill"],
        skills=[{"name": "tone", "mode": "always", "description": "How to sound", "body": "Be polite."},
                {"name": "edge-cases", "mode": "on_demand", "description": "Odd requests", "body": "Ask for help."}],
        rules=[{"name": "no-guessing", "mode": "always", "description": "", "body": "Never guess a price."}],
    )
    d.update(over)
    return d


async def make_live(pool, tenant=A, definition_dict=None):
    """The agent exists with version 1 published (as after an import plus a passed evaluation)."""
    repo = AgentBuilderRepository(pool, tenant)
    v = await repo.import_definition(definition_dict or toy(), created_by="seed@example.com", publish=False, note="Imported")
    return await repo.publish_version(v["id"], meta={"published_by": "seed@example.com", "publish_evidence": {"gate": "test"}})


async def view(c, tenant=A, **kw):
    r = await c.get(base(tenant), headers=hdr(tenant, **kw))
    assert r.status_code == 200, r.text
    return r.json()


async def put(c, section, value, etag, note=None, tenant=A, **kw):
    body = {"value": value, "etag": etag}
    if note:
        body["note"] = note
    return await c.put(base(tenant) + f"/sections/{section}", json=body, headers=hdr(tenant, **kw))


def shape(x):
    """Key paths and JSON types of a body, lists collapsed to their first element: the contract fixtures pin this."""
    if isinstance(x, dict):
        return {k: shape(v) for k, v in sorted(x.items())}
    if isinstance(x, list):
        return [shape(x[0])] if x else []
    return "null" if x is None else type(x).__name__


# ------------------------------------------------------------------------------------------------------------- reading
async def test_editor_view_has_every_section_and_an_etag(c, pool):
    await make_live(pool)
    v = await view(c)
    assert v["etag"].startswith("v1-") and v["pending_draft"] is False and v["head"]["state"] == "published" and v["head"]["live"] is True
    assert v["save"] == {"evaluation_gate": False, "source": "server", "mode": "live", "tenant_value": None, "server_default": False,
                         "gate_off_for_agent": True, "gate_scope": "default"}
    assert v["writable_sections"] == ["instructions", "skills", "rules", "checks", "formula_tools", "output", "data_tables", "limits", "starter_update", "kind"]
    s = v["sections"]
    assert s["kind"] == "workflow"
    assert s["instructions"]["text"] == "You qualify requests.\nBe brief."
    assert [x["name"] for x in s["skills"]] == ["tone", "edge-cases"] and s["skills"][1]["mode"] == "on_demand"
    assert s["rules"][0]["name"] == "no-guessing"
    assert s["tools"] == {"enabled": ["submit_output", "load_skill"], "required": []}
    assert s["output"]["routing"]["field"] == "decision" and s["checks"] == [] and s["tables"] == [] and s["knowledge"]["rulebooks"] == []
    one = (await c.get(base() + "/sections/skills", headers=hdr())).json()
    assert one["section"] == "skills" and one["writable"] is True and one["etag"] == v["etag"] and len(one["value"]) == 2
    assert (await c.get(base() + "/sections/checks", headers=hdr())).json()["writable"] is True
    assert (await c.get(base() + "/sections/nope", headers=hdr())).status_code == 404
    assert (await c.get(base(B) + "/sections/skills", headers=hdr(B))).status_code == 404  # another tenant has no such agent


async def test_view_shape_equals_the_contract_fixture(c, pool):
    await make_live(pool)
    assert shape(await view(c)) == shape(json.loads((FIX / "draft.get.json").read_text()))


async def test_a_chat_agent_can_be_stored_and_has_chat_settings(c, pool):
    await make_live(pool, definition_dict=toy(kind="chat", chat={"max_follow_ups": 2}))
    v = await view(c)
    assert v["agent"]["kind"] == "chat" and v["sections"]["chat"] == {"max_follow_ups": 2} and "chat" in v["writable_sections"]
    r = await put(c, "chat", {"max_follow_ups": 5}, v["etag"])
    assert r.status_code == 200, r.text
    assert (await view(c))["sections"]["chat"] == {"max_follow_ups": 5}


async def make_shared_table(pool):
    """The two tables the .NET API owns, as much of them as the agents service reads."""
    table_id = "33333333-3333-3333-3333-333333333333"
    await pool.execute(
        "CREATE SCHEMA IF NOT EXISTS workflow;"
        "CREATE TABLE IF NOT EXISTS workflow.data_tables (id uuid PRIMARY KEY, tenant_id uuid, name text, columns_json jsonb, source_type varchar(32) NOT NULL DEFAULT 'MANUAL', is_deleted boolean DEFAULT false);"
        "CREATE TABLE IF NOT EXISTS workflow.data_table_rows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, data jsonb, created_at_utc timestamptz DEFAULT now())")
    await pool.execute("DELETE FROM workflow.data_table_rows")
    await pool.execute("DELETE FROM workflow.data_tables")
    await pool.execute("INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json) VALUES ($1::uuid, $2::uuid, 'Price list', $3::jsonb)",
                       table_id, A, json.dumps([{"key": "c1", "label": "Part", "type": "text"}]))
    for part in ("A-1", "50% off", "B_2"):
        await pool.execute("INSERT INTO workflow.data_table_rows (table_id, data) VALUES ($1::uuid, $2::jsonb)", table_id, json.dumps({"c1": part}))
    return table_id


async def test_a_shared_table_is_linked_by_an_administrator_and_read_as_it_is(c, pool):
    from app.agent_builder.store.data_tables_repo import DataTablesRepository

    await make_live(pool)
    table_id = await make_shared_table(pool)
    link = [{"name": "price_list", "table_id": table_id}]
    refused = await put(c, "data_tables", link, (await view(c))["etag"], role="tenant_user", perms="view,edit")
    assert refused.status_code == 422, refused.text
    unknown = await put(c, "data_tables", [{"name": "gone", "table_id": "44444444-4444-4444-4444-444444444444"}], (await view(c))["etag"])
    assert unknown.status_code == 422
    saved = await put(c, "data_tables", link, (await view(c))["etag"])
    assert saved.status_code == 200, saved.text
    after = await view(c)
    assert after["sections"]["data_tables"][0]["title"] == "Price list" and "find_rows" in after["sections"]["tools"]["enabled"]

    shared = DataTablesRepository(AgentBuilderRepository(pool, A))
    assert [r["c1"] for r in await shared.rows(table_id, [("c1", " a-1 ")], None, 5)] == ["A-1"]
    assert [r["c1"] for r in await shared.rows(table_id, [], "50%", 5)] == ["50% off"]
    assert [r["c1"] for r in await shared.rows(table_id, [], "_", 5)] == ["B_2"]
    assert await DataTablesRepository(AgentBuilderRepository(pool, B)).table(table_id) is None

    removed = await put(c, "data_tables", [], after["etag"])
    assert removed.status_code == 200 and "find_rows" not in (await view(c))["sections"]["tools"]["enabled"]


# ------------------------------------------------------------------------------------------------------------ concurrency
async def test_stale_etag_is_refused_and_nothing_is_written(c, pool):
    await make_live(pool)
    first = await view(c)
    r = await put(c, "instructions", "Editor one.", first["etag"], actor="one@example.com")
    assert r.status_code == 200, r.text
    r2 = await put(c, "instructions", "Editor two.", first["etag"], actor="two@example.com")  # still holds the old etag
    assert r2.status_code == 409
    detail = r2.json()["detail"]
    assert detail["error"] == "stale_etag" and detail["current_etag"] == r.json()["etag"]
    assert (await view(c))["sections"]["instructions"]["text"] == "Editor one."
    assert len(await AgentBuilderRepository(pool, A).list_versions(str((await AgentBuilderRepository(pool, A).find_agent_by_slug(SLUG))["id"]))) == 2


async def test_etag_is_required_and_accepted_as_if_match_header(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    r = await c.put(base() + "/sections/instructions", json={"value": "x"}, headers=hdr())
    assert r.status_code == 422 and r.json()["detail"]["error"] == "etag_required"
    r = await c.put(base() + "/sections/instructions", json={"value": "From the header."}, headers={**hdr(), "If-Match": f'"{etag}"'})
    assert r.status_code == 200 and r.json()["outcome"] == "published"


# -------------------------------------------------------------------------------------------------------------- validation
async def test_invalid_content_is_refused_with_readable_paths_and_stores_nothing(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    cases = [
        ("skills", [{"name": "bad name\nwith newline", "mode": "always", "body": "x"}], "skills[0].name"),
        ("skills", [{"name": "`tick`", "mode": "always", "body": "x"}], "skills[0].name"),
        ("skills", [{"name": "a", "mode": "always", "body": "x"}, {"name": "A", "mode": "always", "body": "y"}], "skills[1].name"),
        ("skills", [{"name": "ok", "mode": "sometimes", "body": "x"}], "skills[0].mode"),
        ("skills", [{"name": "ok", "mode": "always", "body": "  "}], "skills[0].body"),
        ("skills", [{"name": "ok", "mode": "always", "body": "x", "color": "red"}], "skills[0].color"),
        ("skills", "not a list", "skills"),
        ("rules", [{"name": "r", "mode": "always", "body": "x", "enabled": True}], "rules[0].enabled"),
        ("instructions", "   ", "instructions"),
        ("instructions", 5, "instructions"),
    ]
    for section, value, path in cases:
        r = await put(c, section, value, etag)
        assert r.status_code == 422, (section, value, r.text)
        d = r.json()["detail"]
        assert d["error"] == "invalid" and path in [i["path"] for i in d["issues"]], (value, d)
    assert (await view(c))["etag"] == etag  # nothing was stored


async def test_on_demand_skill_without_the_load_tool_is_refused_in_plain_words(c, pool):
    await make_live(pool, definition_dict=toy(tools=["submit_output"], skills=[], rules=[]))
    etag = (await view(c))["etag"]
    r = await put(c, "skills", [{"name": "later", "mode": "on_demand", "body": "x"}], etag)
    assert r.status_code == 422
    assert "load_skill" in json.dumps(r.json()["detail"]["issues"])


async def test_read_only_sections_cannot_be_saved(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    for section in ("knowledge", "tables", "tools", "records"):
        r = await put(c, section, [], etag)
        assert r.status_code == 422 and r.json()["detail"]["error"] == "section_read_only", section
    assert (await put(c, "nope", [], etag)).status_code == 404


async def test_the_example_mode_works_for_skills_and_rules(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    skills = [{"name": "worked-example", "mode": "example", "description": "A sample", "body": "Input A gives output B."}]
    r = await put(c, "skills", skills, etag)
    assert r.status_code == 200, r.text
    assert (await view(c))["sections"]["skills"][0]["mode"] == "example"


# -------------------------------------------------------------------------------------------- Save = a new live version
async def test_save_creates_a_new_immutable_version_that_goes_live(c, pool):
    await make_live(pool)
    before = await view(c)
    new_text = "You qualify requests.\nBe brief. Always greet first."
    r = await put(c, "instructions", new_text, before["etag"], note="Greet first")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["outcome"] == "published" and body["live"] is True
    assert body["version"]["number"] == 2 and body["version"]["state"] == "published" and body["version"]["note"] == "Greet first"
    assert body["version"]["saved_by"] == "admin@example.com" and body["version"]["saved_at"] and body["version"]["live"] is True
    assert body["etag"] != before["etag"] and body["save"]["mode"] == "live"
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug(SLUG)
    versions = {v["number"]: v for v in await repo.list_versions(str(agent["id"]))}
    assert str(agent["current_version_id"]) == str(versions[2]["id"])
    assert versions[1]["state"] == "retired" and versions[1]["definition"]["instructions"].endswith("Be brief.")  # the old one is untouched
    assert versions[2]["definition"]["instructions"] == new_text and versions[2]["definition"]["version"] == 2
    assert versions[2]["meta"]["publish_evidence"] == {"gate": "save_live"}
    # a new run resolves the live version
    assert (await view(c))["live"]["number"] == 2


async def test_saving_skills_and_rules_keeps_order_flags_and_other_sections(c, pool):
    await make_live(pool)
    v = await view(c)
    skills = [{"name": "edge-cases", "mode": "always", "description": "Odd requests", "body": "Ask for help.", "enabled": False},
              {"name": "tone", "mode": "on_demand", "description": "How to sound", "body": "Be polite.", "enabled": True},
              {"name": "added", "mode": "always", "description": "", "body": "New skill."}]
    r = await put(c, "skills", skills, v["etag"])
    assert r.status_code == 200, r.text
    after = await view(c)
    assert [(s["name"], s["mode"], s["enabled"]) for s in after["sections"]["skills"]] == [("edge-cases", "always", False), ("tone", "on_demand", True), ("added", "always", True)]
    assert after["sections"]["instructions"] == v["sections"]["instructions"] and after["sections"]["rules"] == v["sections"]["rules"]
    assert after["sections"]["output"] == v["sections"]["output"] and after["sections"]["tools"] == v["sections"]["tools"]
    r = await put(c, "rules", [{"name": "no-guessing", "mode": "example", "description": "d", "body": "Never guess."}], after["etag"])
    assert r.status_code == 200 and (await view(c))["sections"]["rules"][0]["mode"] == "example"


async def test_saving_the_same_content_writes_no_version(c, pool):
    await make_live(pool)
    v = await view(c)
    r = await put(c, "skills", [{k: s[k] for k in ("name", "mode", "enabled", "description", "body")} for s in v["sections"]["skills"]], v["etag"])
    assert r.status_code == 200 and r.json()["outcome"] == "unchanged" and r.json()["etag"] == v["etag"]
    assert (await view(c))["head"]["number"] == 1


# ------------------------------------------------------------------------------------------- the evaluation gate (draft)
async def test_gate_on_keeps_a_draft_until_published_and_never_changes_the_live_version(c, pool):
    await make_live(pool)
    r = await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    assert r.status_code == 200 and r.json() == {"evaluation_gate": True, "source": "tenant", "mode": "draft", "tenant_value": True, "server_default": False,
                                                              "gate_off_for_agent": False, "gate_scope": "tenant"}
    v = await view(c)
    r1 = await put(c, "instructions", "Draft text one.", v["etag"])
    assert r1.status_code == 200, r1.text
    b1 = r1.json()
    assert b1["outcome"] == "draft" and b1["live"] is False and b1["needs"] == "evaluation" and b1["version"]["number"] == 2 and b1["version"]["state"] == "draft"
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug(SLUG)
    live = await repo.get_version(str(agent["current_version_id"]))
    assert live["number"] == 1 and live["definition"]["instructions"].startswith("You qualify")  # runs keep using version 1
    after = await view(c)
    assert after["pending_draft"] is True and after["head"]["number"] == 2 and after["live"]["number"] == 1
    assert after["sections"]["instructions"]["text"] == "Draft text one."
    r2 = await put(c, "instructions", "Draft text two.", after["etag"])  # one open draft per agent: edited in place
    assert r2.json()["version"]["number"] == 2 and r2.json()["outcome"] == "draft"
    # the existing publish endpoint still demands an evaluation
    pub = await c.post(f"/internal/agent-builder/tenants/{A}/agent-versions/{r2.json()['version']['id']}/publish", json={}, headers=hdr())
    assert pub.status_code == 409 and pub.json()["detail"]["error"] == "publish_gate_failed"
    # switching the gate off: the next Save publishes the open draft with the new change
    await c.put(base() + "/settings", json={"evaluation_gate": False}, headers=hdr())
    last = await put(c, "instructions", "Final text.", r2.json()["etag"])
    assert last.json()["outcome"] == "published" and last.json()["version"]["number"] == 2
    assert [v["number"] for v in await repo.list_versions(str(agent["id"]))] == [2, 1]


async def test_the_server_default_can_turn_the_gate_on_and_a_tenant_value_wins(c, pool, monkeypatch):
    await make_live(pool)
    monkeypatch.setattr(config._base_settings(), "agent_builder_save_requires_evaluation", True, raising=False)
    s = (await c.get(base() + "/settings", headers=hdr())).json()
    assert s["evaluation_gate"] is True and s["source"] == "server"
    await c.put(base() + "/settings", json={"evaluation_gate": False}, headers=hdr())
    assert (await c.get(base() + "/settings", headers=hdr())).json()["mode"] == "live"
    await c.put(base() + "/settings", json={"evaluation_gate": None}, headers=hdr())
    assert (await c.get(base() + "/settings", headers=hdr())).json()["source"] == "server"
    assert (await c.put(base() + "/settings", json={"evaluation_gate": "yes"}, headers=hdr())).status_code == 422


async def test_a_failed_static_publish_check_saves_a_draft_and_says_why(c, pool, monkeypatch):
    """The loader accepts the edit but the static publish check does not (here: the check set reads a table the tenant does not have):
    the edit is kept as the draft, the live version stays, and the answer names the issues."""
    await make_live(pool)
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug(SLUG)

    async def failing_check(r, version):
        return [type("I", (), {"__str__": lambda self: "validators[0].expect: table 'missing_table' is not known"})()]

    monkeypatch.setattr("app.agent_builder.validators.adapter.publish_check", failing_check)
    v = await view(c)
    r = await put(c, "instructions", "Kept as a draft.", v["etag"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["outcome"] == "draft" and body["live"] is False and body["needs"] == "fixes"
    assert body["publish_blocked"] == {"error": "definition_check_failed", "issues": ["validators[0].expect: table 'missing_table' is not known"]}
    assert (await repo.get_version(str((await repo.get_agent(str(agent["id"])))["current_version_id"])))["number"] == 1
    assert (await view(c))["sections"]["instructions"]["text"] == "Kept as a draft."


# ------------------------------------------------------------------------------------------------- history, diff, rollback
async def test_history_lists_who_when_and_note_and_diff_shows_the_change(c, pool):
    await make_live(pool)
    v = await view(c)
    r = await put(c, "instructions", "You qualify requests.\nBe very brief.", v["etag"], note="Shorter", actor="ann@example.com")
    r = await put(c, "skills", [{"name": "tone", "mode": "always", "description": "How to sound", "body": "Be warm."},
                                 {"name": "fresh", "mode": "always", "description": "", "body": "New."}], r.json()["etag"], note="Warmer", actor="bob@example.com")
    assert r.status_code == 200, r.text
    h = (await c.get(base() + "/history", headers=hdr())).json()["versions"]
    assert [(x["number"], x["state"], x["saved_by"], x["note"], x["live"]) for x in h] == [
        (3, "published", "bob@example.com", "Warmer", True), (2, "retired", "ann@example.com", "Shorter", False), (1, "retired", "seed@example.com", "Imported", False)]
    d = (await c.get(base() + "/diff", headers=hdr())).json()  # head against the one before it
    assert d["from"]["number"] == 2 and d["to"]["number"] == 3 and d["changed"] is True
    assert d["instructions"]["changed"] is False
    assert d["skills"]["added"] == ["fresh"] and d["skills"]["removed"] == ["edge-cases"]
    tone = d["skills"]["changed_items"][0]
    assert tone["name"] == "tone" and tone["fields"] == ["body"] and "+Be warm." in tone["body_diff"] and "-Be polite." in tone["body_diff"]
    d2 = (await c.get(base() + "/diff?from=1&to=2", headers=hdr())).json()
    assert d2["instructions"]["changed"] is True and "+Be very brief." in d2["instructions"]["diff"] and d2["skills"]["changed"] is False
    assert d2["other_sections_changed"] == []
    assert (await c.get(base() + "/diff?from=1&to=9", headers=hdr())).status_code == 404
    only = (await c.get(base() + "/diff?to=1", headers=hdr()))
    assert only.status_code == 404 and only.json()["detail"]["error"] == "no_previous_version"


async def test_rollback_republishes_an_earlier_version_as_a_new_one(c, pool):
    await make_live(pool)
    v = await view(c)
    r = await put(c, "instructions", "Version two text.", v["etag"])
    etag2 = r.json()["etag"]
    stale = await c.post(base() + "/rollback", json={"version": 1, "etag": v["etag"]}, headers=hdr())
    assert stale.status_code == 409 and stale.json()["detail"]["error"] == "stale_etag"
    rb = await c.post(base() + "/rollback", json={"version": 1, "etag": etag2, "note": "Back to the start"}, headers=hdr(actor="lee@example.com"))
    assert rb.status_code == 200, rb.text
    body = rb.json()
    assert body["outcome"] == "rolled_back" and body["live"] is True and body["version"]["number"] == 3 and body["version"]["rolled_back_from"] == 1
    assert body["version"]["saved_by"] == "lee@example.com" and body["version"]["note"] == "Back to the start"
    after = await view(c)
    assert after["sections"]["instructions"]["text"] == "You qualify requests.\nBe brief." and after["live"]["number"] == 3 and after["etag"] == body["etag"]
    live_v = await c.post(base() + "/rollback", json={"version": 3, "etag": after["etag"]}, headers=hdr())
    assert live_v.status_code == 409  # already the live version
    assert (await c.post(base() + "/rollback", json={"version": 99, "etag": after["etag"]}, headers=hdr())).status_code == 404
    assert (await c.post(base() + "/rollback", json={"version": 1}, headers=hdr())).status_code == 422  # etag required


async def test_rollback_with_an_open_draft_needs_the_discard_flag(c, pool):
    await make_live(pool)
    v = await view(c)
    await put(c, "instructions", "Live two.", v["etag"])
    await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    d = await put(c, "instructions", "Waiting draft.", (await view(c))["etag"])
    etag = d.json()["etag"]
    r = await c.post(base() + "/rollback", json={"version": 1, "etag": etag}, headers=hdr())
    assert r.status_code == 409 and r.json()["detail"]["error"] == "pending_draft_exists"
    r = await c.post(base() + "/rollback", json={"version": 1, "etag": etag, "discard_pending_draft": True}, headers=hdr())
    assert r.status_code == 200 and r.json()["version"]["number"] == 3
    after = await view(c)
    assert after["pending_draft"] is False and after["sections"]["instructions"]["text"].startswith("You qualify")


async def test_discarding_a_draft_that_has_runs_removes_them_with_it(c, pool):
    """A Try it or evaluation run points at the draft's version row; deleting only the row failed with a foreign-key error."""
    await make_live(pool)
    v = await view(c)
    await put(c, "instructions", "Live two.", v["etag"])
    await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    d = await put(c, "instructions", "Waiting draft.", (await view(c))["etag"])
    draft_id = await pool.fetchval("SELECT id FROM agents.agent_version WHERE state = 'draft' ORDER BY created_at DESC LIMIT 1")
    await pool.execute("INSERT INTO agents.run (tenant_id, agent_version_id, status, started_at) VALUES ($1, $2::uuid, 'running', now())", A, draft_id)
    r = await c.post(base() + "/rollback", json={"version": 1, "etag": d.json()["etag"], "discard_pending_draft": True}, headers=hdr())
    assert r.status_code == 200 and r.json()["version"]["number"] == 3
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_version WHERE id = $1::uuid", draft_id) == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.run WHERE agent_version_id = $1::uuid", draft_id) == 0
    assert (await view(c))["pending_draft"] is False


async def test_discarding_a_draft_keeps_the_live_version_and_makes_no_new_one(c, pool):
    await make_live(pool)
    v = await view(c)
    await put(c, "instructions", "Live two.", v["etag"])
    await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    d = await put(c, "instructions", "Waiting draft.", (await view(c))["etag"])
    r = await c.post(base() + "/rollback", json={"version": 2, "etag": d.json()["etag"], "discard_pending_draft": True}, headers=hdr())
    assert r.status_code == 200 and r.json()["version"]["number"] == 2 and r.json()["version"]["live"] is True
    after = await view(c)
    assert after["pending_draft"] is False and after["sections"]["instructions"]["text"] == "Live two."
    assert await pool.fetchval("SELECT max(number) FROM agents.agent_version") == 2


async def test_undoing_a_change_removes_the_draft(c, pool):
    await make_live(pool)
    v = await view(c)
    live = await put(c, "instructions", "Live two.", v["etag"])
    await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    d = await put(c, "instructions", "Waiting draft.", (await view(c))["etag"])
    assert d.json()["outcome"] == "draft"
    back = await put(c, "instructions", "Live two.", d.json()["etag"])
    assert back.json()["outcome"] == "unchanged" and back.json()["live"] is True
    assert back.json()["etag"] == live.json()["etag"]
    assert (await view(c))["pending_draft"] is False
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_version WHERE state = 'draft'") == 0


# ------------------------------------------------------------------------------------------------------------------ audit
async def test_every_save_rollback_and_setting_change_leaves_an_audit_row(c, pool):
    await make_live(pool)
    v = await view(c)
    await c.put(base() + "/settings", json={"evaluation_gate": False}, headers=hdr(actor="boss@example.com"))
    r = await put(c, "instructions", "Audited.", v["etag"], note="First", actor="ann@example.com")
    same = await put(c, "instructions", "Audited.", r.json()["etag"], actor="ann@example.com")
    assert same.json()["outcome"] == "unchanged"
    await c.post(base() + "/rollback", json={"version": 1, "etag": r.json()["etag"]}, headers=hdr(actor="lee@example.com"))
    entries = (await c.get(base() + "/audit", headers=hdr())).json()["entries"]
    got = [(e["action"], e["outcome"], e["actor"], e["section"], e["version_number"]) for e in reversed(entries)]
    assert got == [("settings", "settings", "boss@example.com", "evaluation_gate", None), ("save", "published", "ann@example.com", "instructions", 2),
                   ("save", "unchanged", "ann@example.com", "instructions", 2), ("rollback", "rolled_back", "lee@example.com", None, 3)]
    assert entries[0]["detail"]["rolled_back_from"] == 1 and all(e["at"] for e in entries)
    n = await pool.fetchval("SELECT count(*) FROM agents.agent_edit_audit WHERE tenant_id = $1", A)
    assert n == 4
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_edit_audit WHERE tenant_id = $1", B) == 0
    assert set(entries[0]) == set(json.loads((FIX / "audit.get.json").read_text())["entries"][0])


async def test_a_refused_save_writes_no_audit_row_and_no_version(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    assert (await put(c, "skills", [{"name": "bad\nname", "mode": "always", "body": "x"}], etag)).status_code == 422
    assert (await put(c, "instructions", "x", "v1-wrong")).status_code == 409
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_edit_audit") == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_version") == 1


# ------------------------------------------------------------------------------------------------------------- permissions
async def test_permissions_edit_for_saving_manage_for_the_gate_and_none_for_viewers(c, pool):
    await make_live(pool)
    etag = (await view(c))["etag"]
    viewer = hdr(role="tenant_user", perms="view,create")
    editor = hdr(role="tenant_user", perms="view,edit", actor="ed@example.com")
    for method, path, body in (("GET", "", None), ("GET", "/history", None), ("GET", "/diff", None), ("GET", "/audit", None), ("GET", "/settings", None),
                               ("PUT", "/sections/instructions", {"value": "no", "etag": etag}), ("POST", "/rollback", {"version": 1, "etag": etag}),
                               ("PUT", "/settings", {"evaluation_gate": True})):
        r = await c.request(method, base() + path, json=body, headers=viewer)
        assert r.status_code == 403, (method, path)
    assert await pool.fetchval("SELECT count(*) FROM agents.agent_edit_audit") == 0
    assert (await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=editor)).status_code == 403  # edit is not manage
    assert (await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr(role="tenant_user", perms="manage"))).status_code == 200
    await c.put(base() + "/settings", json={"evaluation_gate": False}, headers=hdr())
    ok = await put(c, "instructions", "By an editor.", etag, role="tenant_user", perms="view,edit", actor="ed@example.com")
    assert ok.status_code == 200 and ok.json()["version"]["saved_by"] == "ed@example.com"
    assert (await c.get(base(), headers=hdr(role="workflow_engine"))).status_code == 403
    assert (await c.get(base(), headers={k: v for k, v in hdr().items() if k != "X-Gateway-Key"})).status_code in (401, 403)
    # another tenant's admin cannot reach this tenant's agent
    assert (await c.get(base(A), headers=hdr(B))).status_code == 403


async def test_tenants_are_isolated(c, pool):
    await make_live(pool, A)
    await make_live(pool, B, toy(instructions="Tenant B instructions."))
    a, b = await view(c, A), await view(c, B)
    assert a["sections"]["instructions"]["text"].startswith("You qualify") and b["sections"]["instructions"]["text"] == "Tenant B instructions."
    r = await put(c, "instructions", "A edits.", a["etag"], tenant=A)
    assert r.status_code == 200
    assert (await view(c, B))["sections"]["instructions"]["text"] == "Tenant B instructions." and (await view(c, B))["etag"] == b["etag"]
    assert (await put(c, "instructions", "bad", a["etag"], tenant=B)).status_code == 409  # A's etag means nothing in B


# ----------------------------------------------------------------------------------------------- contract fixtures (writer)
async def test_write_contract_fixtures_when_asked(c, pool):
    """``P4_WRITE_FIXTURES=1 pytest tests/agent_builder/test_p4_draft_pg.py -k write_contract`` regenerates contracts/agent-builder/fixtures/draft
    from real answers (ids and times normalised). Without the variable the test only checks that every fixture is valid JSON."""
    import os
    import re

    if not os.environ.get("P4_WRITE_FIXTURES"):
        for p in FIX.glob("*.json"):
            json.loads(p.read_text(encoding="utf-8"))
        return
    ids: dict[str, str] = {}

    def norm(obj):
        text = json.dumps(obj, indent=2, ensure_ascii=False)
        text = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
                      lambda m: ids.setdefault(m.group(0), f"00000000-0000-4000-8000-{len(ids) + 1:012d}"), text)
        text = re.sub(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:\+00:00|Z)", "2026-11-16T09:30:00+00:00", text)
        return text + "\n"

    def out(name, obj):
        FIX.mkdir(parents=True, exist_ok=True)
        (FIX / name).write_text(norm(obj), encoding="utf-8")

    await make_live(pool)
    v = await view(c)
    out("draft.get.json", v)
    out("section.skills.get.json", (await c.get(base() + "/sections/skills", headers=hdr())).json())
    skills = [{k: s[k] for k in ("name", "mode", "enabled", "description", "body")} for s in v["sections"]["skills"]]
    skills[0]["body"] = "Be polite and warm."
    req = {"value": skills, "note": "Warmer tone", "etag": v["etag"]}
    out("section.put.request.json", req)
    r = await c.put(base() + "/sections/skills", json=req, headers=hdr(actor="ann@example.com"))
    out("section.put.response.published.json", r.json())
    stale = await c.put(base() + "/sections/skills", json=req, headers=hdr())
    out("error.stale_etag.json", stale.json())
    cur = r.json()["etag"]
    out("error.invalid.json", (await put(c, "skills", [{"name": "bad\nname", "mode": "always", "body": "x"}, {"name": "ok", "mode": "sometimes", "body": "y"}], cur)).json())
    out("error.section_read_only.json", (await put(c, "tools", [], cur)).json())
    out("error.etag_required.json", (await c.put(base() + "/sections/instructions", json={"value": "x"}, headers=hdr())).json())
    out("history.get.json", (await c.get(base() + "/history", headers=hdr())).json())
    out("diff.get.json", (await c.get(base() + "/diff", headers=hdr())).json())
    rb_req = {"version": 1, "note": "Back to the original", "etag": cur}
    out("rollback.request.json", rb_req)
    out("rollback.response.json", (await c.post(base() + "/rollback", json=rb_req, headers=hdr(actor="lee@example.com"))).json())
    out("settings.get.json", (await c.get(base() + "/settings", headers=hdr())).json())
    out("settings.put.request.json", {"evaluation_gate": True})
    await c.put(base() + "/settings", json={"evaluation_gate": True}, headers=hdr())
    out("settings.put.response.json", (await c.get(base() + "/settings", headers=hdr())).json())
    nxt = await view(c)
    d = await put(c, "instructions", "Draft until evaluated.", nxt["etag"], note="Needs the gate")
    out("section.put.response.draft.json", d.json())
    out("audit.get.json", (await c.get(base() + "/audit", headers=hdr())).json())


async def test_a_starter_update_is_saved_as_a_draft_only(c, pool, monkeypatch):
    from app.agent_builder import starter_updates

    await make_live(pool)
    before = await view(c)
    live_id = before["live"]["id"]
    note = await pool.fetchval("SELECT note FROM agents.agent_version WHERE id = $1::uuid", live_id)
    monkeypatch.setattr(starter_updates, "INSTALL_NOTE", note)  # the seeded version stands for the installed starter
    definition = await pool.fetchval("SELECT definition FROM agents.agent_version WHERE id = $1::uuid", live_id)
    shipped = starter_updates._canonical(json.loads(definition) if isinstance(definition, str) else definition)
    shipped["instructions"] = "Newer instructions."
    monkeypatch.setattr(starter_updates, "shipped_definition", lambda slug: shipped)
    v = await view(c)
    assert v["sections"]["starter_update"] == {"available": True, "changes": ["instructions"], "conflicts": []}
    r = await put(c, "starter_update", {"take": []}, v["etag"])
    assert r.status_code == 200, r.text
    assert r.json()["outcome"] == "draft" and r.json()["live"] is False
    after = await view(c)
    assert after["live"]["id"] == live_id and after["pending_draft"] is True
    assert after["sections"]["instructions"]["text"] == "Newer instructions." and after["sections"]["starter_update"]["available"] is False
