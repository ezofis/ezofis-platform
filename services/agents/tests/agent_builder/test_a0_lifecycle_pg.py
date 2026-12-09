"""Agents module slice A0 on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): create, import (check), export, update, archive,
restore, delete, the overview with last run and review rate, templates, permissions, tenant isolation, audit rows, and the contract fixtures."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
import yaml
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api, draft_api, lifecycle_api, overview, templates_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import definition

pytestmark = needs_db
A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "lifecycle"
ROOT = "/internal/agent-builder/tenants"


def hdr(tenant=A, role="tenant_admin", perms=None, actor="admin@example.com"):
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": actor, "X-Tenant-Id": tenant}
    if perms is not None:
        h["X-Actor-Perms"] = perms
    return h


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


@pytest.fixture
async def c(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    for r in (run_api.router, catalog_api.router, draft_api.router, lifecycle_api.router, overview.router, templates_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def shape(x):
    """Key paths and JSON types of a body, lists collapsed to their first element: the contract fixtures pin this."""
    if isinstance(x, dict):
        return {k: shape(v) for k, v in sorted(x.items())}
    if isinstance(x, list):
        return [shape(x[0])] if x else []
    return "null" if x is None else type(x).__name__


def fixture(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def same_keys(actual, expected, where=""):
    """Every key of the fixture exists in the answer with the same type (null in the fixture matches anything)."""
    if isinstance(expected, dict):
        assert isinstance(actual, dict), where
        assert set(actual) == set(expected), f"{where}: {sorted(set(actual) ^ set(expected))}"
        for k in expected:
            same_keys(actual[k], expected[k], f"{where}.{k}")
    elif isinstance(expected, list) and expected:
        assert isinstance(actual, list), where
        if actual:
            same_keys(actual[0], expected[0], where + "[]")
    elif expected is not None and actual is not None:
        assert type(actual) is type(expected), f"{where}: {type(actual).__name__} vs {type(expected).__name__}"


async def audit_rows(pool, tenant=A):
    return await pool.fetch("SELECT * FROM agents.agent_lifecycle_audit WHERE tenant_id = $1 ORDER BY at, id", tenant)


# --------------------------------------------------------------------------------------------------------------------- create
async def test_create_blank_makes_a_valid_draft_and_audits(c, pool):
    body = fixture("create.request.json")
    r = await c.post(f"{ROOT}/{A}/agents", json=body, headers=hdr())
    assert r.status_code == 201, r.text
    out = r.json()
    same_keys(out, fixture("create.response.json"))
    assert out["agent"]["slug"] == "expense-check" and out["agent"]["status"] == "draft" and out["agent"]["current_version"] is None
    assert out["version"]["number"] == 1 and out["version"]["state"] == "draft"
    repo = AgentBuilderRepository(pool, A)
    from app.agent_builder.store.draft_repo import SETTING_AGENT_GATE_PREFIX, DraftRepository

    stamped = await DraftRepository(repo).get_setting(SETTING_AGENT_GATE_PREFIX + str((await repo.find_agent_by_slug("expense-check"))["id"]))
    assert stamped is True  # a new agent starts with the evaluation gate on
    d = (await repo.get_version(out["version"]["id"]))["definition"]
    assert "Check expense claims" in d["instructions"] and d["inputs"]["documents"] == ["ticket.attachments"] and "read_document" in d["tools"]
    rows = await audit_rows(pool)
    assert [x["action"] for x in rows] == ["create"] and rows[0]["actor"] == "admin@example.com" and rows[0]["agent_slug"] == "expense-check"
    assert "instructions" not in json.dumps(dict(rows[0]), default=str)


async def test_create_takes_a_free_slug_and_refuses_bad_input(c, pool):
    first = (await c.post(f"{ROOT}/{A}/agents", json={"name": "Expense check"}, headers=hdr())).json()
    second = await c.post(f"{ROOT}/{A}/agents", json={"name": "Expense check"}, headers=hdr())
    assert second.status_code == 201 and second.json()["agent"]["slug"] == first["agent"]["slug"] + "-2"
    for bad in ({"name": "  "}, {"name": "x" * 81}, {"name": "ok", "purpose": "p" * 501}, {"name": "ok", "accepts": ["fax"]}):
        r = await c.post(f"{ROOT}/{A}/agents", json=bad, headers=hdr())
        assert r.status_code in (422,), (bad, r.text)
    assert (await c.post(f"{ROOT}/{A}/agents", json={"name": "ok", "extra": 1}, headers=hdr())).status_code == 422
    # a name that is only symbols still gets a usable slug
    assert (await c.post(f"{ROOT}/{A}/agents", json={"name": "!!!"}, headers=hdr())).json()["agent"]["slug"] == "agent"


async def test_create_needs_the_create_action(c):
    assert (await c.post(f"{ROOT}/{A}/agents", json={"name": "x"}, headers=hdr(role="tenant_user", perms="view,edit"))).status_code == 403
    assert (await c.post(f"{ROOT}/{A}/agents", json={"name": "x"}, headers=hdr(role="tenant_user", perms="create"))).status_code == 201
    assert (await c.post(f"{ROOT}/{A}/agents", json={"name": "x"}, headers=hdr(tenant=B))).status_code == 403  # header says B, path says A


# --------------------------------------------------------------------------------------------------------------------- import
async def test_import_check_then_create(c, pool):
    body = fixture("import.request.json")
    chk = await c.post(f"{ROOT}/{A}/agent-import?check=true", json=body, headers=hdr())
    assert chk.status_code == 200, chk.text
    same_keys(chk.json(), fixture("import.check.ok.json"))
    assert chk.json()["ok"] is True and chk.json()["found"]["tools"] == 1
    assert await AgentBuilderRepository(pool, A).find_agent_by_slug("leave-request-check") is None  # a check stores nothing

    bad = await c.post(f"{ROOT}/{A}/agent-import?check=true", json={"definition": "agent: x\nname: X\n", "format": "yaml"}, headers=hdr())
    assert bad.status_code == 200 and bad.json()["ok"] is False and bad.json()["issues"][0]["path"] == "instructions"
    same_keys(bad.json(), fixture("import.check.invalid.json"))

    made = await c.post(f"{ROOT}/{A}/agent-import", json=body, headers=hdr())
    assert made.status_code == 201, made.text
    same_keys(made.json(), fixture("import.response.json"))
    assert made.json()["agent"]["status"] == "draft" and made.json()["version"]["state"] == "draft"

    again = await c.post(f"{ROOT}/{A}/agent-import", json=body, headers=hdr())
    assert again.status_code == 409 and again.json()["detail"]["error"] == "slug_exists" and again.json()["detail"]["suggested_slug"] == "leave-request-check-2"
    taken = await c.post(f"{ROOT}/{A}/agent-import?check=true", json=body, headers=hdr())
    assert taken.json()["ok"] is False and taken.json()["slug_taken"] is True and taken.json()["suggested_slug"] == "leave-request-check-2"
    assert (await c.post(f"{ROOT}/{A}/agent-import", json={"definition": "agent: x\nname: X\n", "format": "yaml"}, headers=hdr())).json()["detail"]["error"] == "invalid_definition"
    assert [x["action"] for x in await audit_rows(pool)] == ["import"]


# --------------------------------------------------------------------------------------------------------------------- export
async def test_export_yaml_and_json_round_trip(c):
    await c.post(f"{ROOT}/{A}/agent-import", json=fixture("import.request.json"), headers=hdr())
    r = await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition", headers=hdr())
    assert r.status_code == 200, r.text
    same_keys(r.json(), fixture("export.get.json"))
    assert r.json()["filename"] == "leave-request-check-v1.yaml" and yaml.safe_load(r.json()["content"])["agent"] == "leave-request-check"
    j = (await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition?format=json&version=1", headers=hdr())).json()
    assert json.loads(j["content"])["name"] == "Leave request check" and j["filename"].endswith(".json")
    # what an export gives can be imported as another agent
    text = r.json()["content"].replace("agent: leave-request-check", "agent: copy-of-leave")
    assert (await c.post(f"{ROOT}/{A}/agent-import", json={"definition": text, "format": "yaml"}, headers=hdr())).status_code == 201
    assert (await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition?version=9", headers=hdr())).status_code == 404
    assert (await c.get(f"{ROOT}/{A}/agents/nope/definition", headers=hdr())).status_code == 404
    assert (await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition?format=xml", headers=hdr())).status_code == 422
    assert (await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition", headers=hdr(role="tenant_user", perms="view,edit"))).status_code == 403
    assert (await c.get(f"{ROOT}/{A}/agents/leave-request-check/definition", headers=hdr(role="tenant_user", perms="export"))).status_code == 200


# ------------------------------------------------------------------------------------------- update, archive, restore, delete
async def test_update_archive_restore_delete(c, pool):
    await c.post(f"{ROOT}/{A}/agents", json={"name": "Expense check", "purpose": "Old purpose"}, headers=hdr())
    base = f"{ROOT}/{A}/agents/expense-check"
    up = await c.patch(base, json=fixture("update.request.json") | {"name": "Expense claims", "purpose": "New purpose"}, headers=hdr(perms=None))
    assert up.status_code == 200 and up.json()["agent"]["name"] == "Expense claims" and up.json()["agent"]["purpose"] == "New purpose"
    same_keys(up.json(), fixture("agent.response.json"))
    assert up.json()["agent"]["slug"] == "expense-check"  # the slug never changes
    assert (await c.patch(base, json={}, headers=hdr())).status_code == 422
    assert (await c.patch(base, json={"name": " "}, headers=hdr())).status_code == 422
    assert (await c.patch(f"{ROOT}/{A}/agents/nope", json={"name": "x"}, headers=hdr())).status_code == 404

    ar = await c.post(base + "/archive", headers=hdr())
    assert ar.status_code == 200 and ar.json()["agent"]["status"] == "archived"
    assert (await c.post(base + "/archive", headers=hdr())).status_code == 200  # again: no second audit row
    rs = await c.post(base + "/restore", headers=hdr())
    assert rs.json()["agent"]["status"] == "draft"
    assert (await c.post(base + "/restore", headers=hdr())).json()["agent"]["status"] == "draft"
    assert (await c.post(base + "/archive", headers=hdr(role="tenant_user", perms="view,edit,create"))).status_code == 403

    d = await c.delete(base, headers=hdr())
    assert d.status_code == 200 and d.json() == {"deleted": True, "slug": "expense-check"}
    assert (await c.delete(base, headers=hdr())).status_code == 404
    rows = await audit_rows(pool)
    assert [x["action"] for x in rows] == ["create", "update", "archive", "restore", "delete"]
    upd = rows[1]
    assert json.loads(upd["before"]) == {"name": "Expense check", "purpose": "Old purpose"} and json.loads(upd["after"])["name"] == "Expense claims"
    assert rows[4]["agent_id"] is None and rows[4]["agent_slug"] == "expense-check"


async def test_delete_refuses_an_agent_that_was_live_or_has_runs(c, pool):
    repo = AgentBuilderRepository(pool, A)
    v = await repo.import_definition(definition(), created_by="seed@example.com", publish=False)
    await repo.publish_version(v["id"], meta={"published_by": "seed@example.com", "publish_evidence": {"gate": "test"}})
    r = await c.delete(f"{ROOT}/{A}/agents/toy", headers=hdr())
    assert r.status_code == 409 and r.json()["detail"]["error"] == "has_history"
    assert (await c.post(f"{ROOT}/{A}/agents/toy/archive", headers=hdr())).json()["agent"]["status"] == "archived"
    assert (await c.post(f"{ROOT}/{A}/agents/toy/restore", headers=hdr())).json()["agent"]["status"] == "active"  # it has a live version
    # a draft that has runs (a test run of a draft) cannot be deleted either
    d = await repo.import_definition(definition(agent="draftrun"), created_by="seed@example.com", publish=False)
    run, _ = await repo.create_run(d["id"], correlation_id="c")
    assert (await c.delete(f"{ROOT}/{A}/agents/draftrun", headers=hdr())).status_code == 409
    assert run


# --------------------------------------------------------------------------------------------------------------------- overview
async def _seed_runs(pool, version_id, specs):
    """specs: (status, outcome, days_ago, source_kind or None)."""
    now = datetime.now(timezone.utc)
    for i, (status, outcome, days, kind) in enumerate(specs):
        refs = {"source": {"kind": kind}} if kind else {}
        await pool.execute(
            "INSERT INTO agents.run (tenant_id, agent_version_id, status, outcome, started_at, finished_at, input_refs) VALUES ($1,$2::uuid,$3,$4,$5,$5,$6::jsonb)",
            A, version_id, status, outcome, now - timedelta(days=days, minutes=i), json.dumps(refs))


async def test_overview_status_last_run_and_review_rate(c, pool):
    repo = AgentBuilderRepository(pool, A)
    live = await repo.import_definition(definition(agent="live-one", name="Live one", description="Does live things"), created_by="o@example.com", publish=False)
    live = await repo.publish_version(live["id"], meta={"published_by": "o@example.com", "publish_evidence": {"gate": "test"}})
    waiting = await repo.import_definition(definition(agent="waiting", name="Waiting"), created_by="o@example.com", publish=False)
    waiting = await repo.publish_version(waiting["id"], meta={"published_by": "o@example.com", "publish_evidence": {"gate": "test"}})
    await repo.save_draft(str(waiting["agent_id"]), definition(agent="waiting", name="Waiting", instructions="Changed text"), created_by="o@example.com")
    await repo.import_definition(definition(agent="fresh", name="Fresh"), created_by="o@example.com", publish=False)
    await repo.import_definition(definition(agent="old", name="Old"), created_by="o@example.com", publish=False)
    await c.post(f"{ROOT}/{A}/agents/old/archive", headers=hdr())

    # 10 real runs in the window: 3 ended in a person's review (2 by status, 1 by outcome); tests, old runs and unfinished runs do not count
    await _seed_runs(pool, str(live["id"]), [("succeeded", "DONE", 1, None)] * 7 + [("review", "NEEDS_REVIEW", 2, None)] * 2 + [("succeeded", "needs_review", 3, None)]
                     + [("review", "NEEDS_REVIEW", 1, "test")] * 4 + [("review", "NEEDS_REVIEW", 45, None)] * 5 + [("running", None, 0, None)])
    r = await c.get(f"{ROOT}/{A}/agent-overview", headers=hdr())
    assert r.status_code == 200, r.text
    out = r.json()
    same_keys({k: v for k, v in out.items() if k != "agents"}, {k: v for k, v in fixture("overview.get.json").items() if k != "agents"})
    rows = {x["slug"]: x for x in out["agents"]}
    assert set(rows) == {"live-one", "waiting", "fresh"}  # archived is not in "all"
    same_keys(rows["live-one"], fixture("overview.get.json")["agents"][0])
    assert rows["live-one"]["status"] == "live" and rows["live-one"]["current_version"] == 1 and rows["live-one"]["purpose"] == "Does live things"
    assert rows["live-one"]["runs_30d"] == 10 and rows["live-one"]["review_rate"] == 0.3 and rows["live-one"]["needs_attention"] is False
    assert rows["live-one"]["last_run_at"] and rows["live-one"]["last_run_outcome"] in ("DONE", None)
    assert rows["waiting"]["status"] == "live_changes_waiting" and rows["waiting"]["changes_waiting"] is True and rows["waiting"]["draft_version"] == 2 and rows["waiting"]["current_version"] == 1
    assert rows["fresh"]["status"] == "draft" and rows["fresh"]["review_rate"] is None and rows["fresh"]["last_run_at"] is None and rows["fresh"]["runs_30d"] == 0
    assert out["counts"] == {"all": 3, "live": 2, "draft": 1, "needs_attention": 0, "archived": 1}

    assert [x["slug"] for x in (await c.get(f"{ROOT}/{A}/agent-overview?filter=archived", headers=hdr())).json()["agents"]] == ["old"]
    assert [x["slug"] for x in (await c.get(f"{ROOT}/{A}/agent-overview?filter=draft", headers=hdr())).json()["agents"]] == ["fresh"]
    assert [x["slug"] for x in (await c.get(f"{ROOT}/{A}/agent-overview?q=LIVE THINGS", headers=hdr())).json()["agents"]] == ["live-one"]
    assert (await c.get(f"{ROOT}/{A}/agent-overview?filter=bogus", headers=hdr())).status_code == 422

    # more review steps push it over the attention threshold
    await _seed_runs(pool, str(live["id"]), [("review", "NEEDS_REVIEW", 1, None)] * 4)
    att = (await c.get(f"{ROOT}/{A}/agent-overview?filter=needs_attention", headers=hdr())).json()
    assert [x["slug"] for x in att["agents"]] == ["live-one"] and att["agents"][0]["review_rate"] == 0.5


async def test_overview_is_tenant_scoped_and_needs_view(c, pool):
    await c.post(f"{ROOT}/{A}/agents", json={"name": "Mine"}, headers=hdr())
    assert (await c.get(f"{ROOT}/{B}/agent-overview", headers=hdr(tenant=B))).json()["agents"] == []
    assert (await c.get(f"{ROOT}/{A}/agent-overview", headers=hdr(role="tenant_user", perms="create"))).status_code == 403
    assert (await c.get(f"{ROOT}/{A}/agent-overview", headers=hdr(role="tenant_user", perms="view"))).status_code == 200
    # the same name in another tenant is not a conflict, and a delete in one tenant never touches the other
    assert (await c.post(f"{ROOT}/{B}/agents", json={"name": "Mine"}, headers=hdr(tenant=B))).json()["agent"]["slug"] == "mine"
    await c.post(f"{ROOT}/{A}/agents/mine/archive", headers=hdr())
    assert (await c.delete(f"{ROOT}/{A}/agents/mine", headers=hdr())).status_code == 200
    assert [x["slug"] for x in (await c.get(f"{ROOT}/{B}/agent-overview", headers=hdr(tenant=B))).json()["agents"]] == ["mine"]


# ------------------------------------------------------------------------------------------------------------------- templates
async def test_templates_list_preview_install(c, pool):
    r = await c.get(f"{ROOT}/{A}/templates", headers=hdr(role="tenant_user", perms="view"))
    assert r.status_code == 200
    same_keys(r.json(), fixture("templates.get.json"))
    ids = [t["id"] for t in r.json()["templates"]]
    assert "message-triage" in ids
    p = await c.get(f"{ROOT}/{A}/templates/message-triage", headers=hdr(role="tenant_user", perms="view"))
    same_keys(p.json(), fixture("template.get.json"))
    assert p.json()["sample_content"] is True
    assert (await c.get(f"{ROOT}/{A}/templates/nope", headers=hdr())).status_code == 404

    assert (await c.post(f"{ROOT}/{A}/templates/message-triage/install", json={}, headers=hdr(role="tenant_user", perms="view,edit"))).status_code == 403
    i = await c.post(f"{ROOT}/{A}/templates/message-triage/install", json=fixture("template.install.request.json"), headers=hdr())
    assert i.status_code == 201, i.text
    same_keys(i.json(), fixture("template.install.response.json"))
    assert i.json()["agent"]["slug"] == "support-message-triage" and i.json()["agent"]["status"] == "draft" and i.json()["agent"]["current_version"] is None
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug("support-message-triage")
    assert agent["owner"] == "admin@example.com" and agent["created_by"] == "admin@example.com"  # the tenant owns the copy
    stored = (await repo.get_version(i.json()["version"]["id"]))["definition"]
    assert stored["agent"] == "support-message-triage" and stored["name"] == "Support message triage"

    plain = await c.post(f"{ROOT}/{A}/templates/message-triage/install", json={}, headers=hdr())
    assert plain.status_code == 201 and plain.json()["agent"]["slug"] == "message-triage"
    conflict = await c.post(f"{ROOT}/{A}/templates/message-triage/install", json={}, headers=hdr())
    assert conflict.status_code == 409 and conflict.json()["detail"]["error"] == "slug_exists" and conflict.json()["detail"]["suggested_slug"] == "message-triage-2"
    assert (await c.post(f"{ROOT}/{A}/templates/nope/install", json={}, headers=hdr())).status_code == 404
    assert [x["action"] for x in await audit_rows(pool)] == ["install_template", "install_template"]


async def test_document_preparation_template_marks_installed_and_offers_updates(c, pool, monkeypatch):
    from app.agent_builder import starter_updates

    i = await c.post(f"{ROOT}/{A}/templates/document-prep/install", json={"name": "Our intake", "slug": "document-prep"}, headers=hdr())
    assert i.status_code == 201, i.text
    rows = {t["id"]: t for t in (await c.get(f"{ROOT}/{A}/templates", headers=hdr())).json()["templates"]}
    assert rows["document-prep"]["installed"] is True and "installed" not in rows["message-triage"]

    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug("document-prep")
    head = (await repo.get_version(i.json()["version"]["id"]))["definition"]
    assert (await starter_updates.compare(repo, agent, head))[1]["available"] is False  # nothing newer ships

    real = templates_api.load_template
    monkeypatch.setattr(templates_api, "load_template", lambda t: {**real(t), "instructions": "Newer instructions."})
    merged, view = await starter_updates.compare(repo, agent, head)
    assert view == {"available": True, "changes": ["instructions"], "conflicts": []}
    assert merged["name"] == "Our intake" and merged["instructions"] == "Newer instructions."  # the copy keeps its own name


def test_document_preparation_template_gives_the_starters_output():
    from app.agent_builder.builtin import builtin_definition
    from app.agent_builder.definition import load_definition

    old = builtin_definition("document-preparation").to_dict()
    new = load_definition(templates_api.load_template("document-prep")).to_dict()
    for key in ("kind", "model", "tools", "skills", "inputs", "validators", "on_failure", "display"):
        assert new.get(key) == old.get(key), key
    schema = new["output"]["json_schema"]
    assert schema["properties"].pop("other_details")["type"] == "array" and "other_details" not in schema["required"]
    assert new["output"] == old["output"]
    assert all(line in new["instructions"] for line in old["instructions"].splitlines())


def test_every_template_loads_and_ships_no_customer_content():
    from app.agent_builder.definition import load_definition

    for tid in templates_api.TEMPLATES:
        d = load_definition(templates_api.load_template(tid))
        assert d.agent == tid and not d.rulebooks, tid
        # A template may declare tables only when it ships invented sample rows for each (installed with it), so the copy can run at once.
        tables = {r.name for r in d.resources if r.kind == "table"}
        assert {r.name for r in d.resources} == tables and set(templates_api.sample_tables(tid, tables)) == tables, tid
        text = (templates_api.TEMPLATES_DIR / f"{tid}.yaml").read_text(encoding="utf-8").lower()
        assert "ftl" not in text and "quote" not in text
