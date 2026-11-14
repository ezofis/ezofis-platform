"""Phase 2 (P2-A) catalog endpoints on a real PostgreSQL: agents list/get/versions/summary, import, starter install, tenant isolation,
the stale-run limit of workflow_engine runs, and the contract fixtures. Skips without AGENT_BUILDER_TEST_DATABASE_URL."""
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api
from app.agent_builder.builtin import builtin_path
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import definition

pytestmark = needs_db
A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
ROOT = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder"
FIX = ROOT / "fixtures" / "responses"


def hdr(tenant, role="tenant_admin", perms=None):
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": "admin@example.com", "X-Tenant-Id": tenant}
    if perms is not None:
        h["X-Actor-Perms"] = perms
    return h


def base(t):
    return f"/internal/agent-builder/tenants/{t}"


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


@pytest.fixture
async def c(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(run_api.router)
    app.include_router(catalog_api.router)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def check_response(name, body):
    """Validate against the contract's responses.schema.json ($defs/<name>)."""
    reg = Registry()
    docs = {}
    for p in ROOT.glob("*.schema.json"):
        d = json.loads(p.read_text(encoding="utf-8"))
        docs[p.name] = d
        reg = reg.with_resource(d["$id"], Resource.from_contents(d))
    rs = docs["responses.schema.json"]
    errors = list(Draft202012Validator({"$ref": f"{rs['$id']}#/$defs/{name}"}, registry=reg).iter_errors(body))
    assert not errors, f"{name}: " + "; ".join(e.message[:150] for e in errors[:4])


async def install(c, tenant=A):
    r = await c.post(base(tenant) + "/starter-agents/install", headers=hdr(tenant, "staff"))
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------ starter install
async def test_starter_install_publishes_document_preparation_and_is_idempotent(c, pool):
    first = await install(c)
    check_response("starterInstall", first)
    by = {i["slug"]: i for i in first["installed"]}
    assert by["document-preparation"]["state"] == "published" and first["skipped"] == []
    assert "ftl-qualify" in by  # published, or a draft with its issues when the tenant has no rule books yet (see the note below)
    again = await install(c)
    assert [i["slug"] for i in again["skipped"]] == ["document-preparation"] or {i["slug"] for i in again["skipped"]} >= {"document-preparation"}
    assert all(i["slug"] != "document-preparation" for i in again["installed"])
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug("document-preparation")
    assert (await repo.get_version(str(agent["current_version_id"])))["meta"]["starter"] is True
    assert len(await repo.list_versions(str(agent["id"]))) == 1  # the second install created nothing


async def test_ftl_qualify_without_its_rule_books_stays_a_draft_with_issues(c):
    first = await install(c)
    q = next(i for i in first["installed"] if i["slug"] == "ftl-qualify")
    assert q["state"] == "draft" and q["issues"], q  # customer rule books / price book are imported separately (builtin.ftl_import)
    r = await c.get(base(A) + "/agents", headers=hdr(A))
    assert [a["slug"] for a in r.json()["agents"]] == ["document-preparation"]  # the list shows published agents by default
    r = await c.get(base(A) + "/agents?status=draft", headers=hdr(A))
    assert [a["slug"] for a in r.json()["agents"]] == ["ftl-qualify"]


async def test_install_is_staff_only(c):
    for role, perms in (("tenant_admin", None), ("tenant_user", "view,create,edit,delete,approve,export,manage"), ("workflow_engine", None)):
        r = await c.post(base(A) + "/starter-agents/install", headers=hdr(A, role, perms))
        assert r.status_code == 403
    assert (await c.get(base(A) + "/agents", headers=hdr(A))).json() == {"agents": []}


# ------------------------------------------------------------------ list / get / versions / summary vs the fixtures
async def test_list_get_versions_have_the_contract_shape(c):
    await install(c)
    lst = (await c.get(base(A) + "/agents", headers=hdr(A))).json()
    check_response("agentsList", lst)
    row = lst["agents"][0]
    fx = next(a for a in json.loads((FIX / "agents.list.json").read_text())["agents"] if a["slug"] == row["slug"])
    for k in ("slug", "name", "description", "kind", "status", "current_version", "icon", "display"):
        assert row[k] == fx[k], k
    detail = (await c.get(base(A) + "/agents/document-preparation", headers=hdr(A))).json()
    check_response("agentDetail", detail)
    assert detail["versions"] == 1 and detail["created_by"] == "admin@example.com"
    vers = (await c.get(base(A) + "/agents/document-preparation/versions", headers=hdr(A))).json()
    check_response("versionList", vers)
    assert vers["versions"][0]["state"] == "published" and vers["versions"][0]["note"] == "Starter agent"
    assert (await c.get(base(A) + "/agents/nope", headers=hdr(A))).status_code == 404
    assert (await c.get(base(A) + "/agents/nope/versions", headers=hdr(A))).status_code == 404
    assert (await c.get(base(A) + "/agents?status=weird", headers=hdr(A))).status_code == 422


@pytest.mark.parametrize("slug", ["document-preparation", "ftl-qualify"])
async def test_version_summary_equals_the_fixture(c, slug):
    await install(c)
    agent = (await c.get(base(A) + f"/agents/{slug}", headers=hdr(A))).json()
    vid = agent["current_version_id"]
    if vid is None:  # ftl-qualify is a draft here: read it through the version list
        vid = (await c.get(base(A) + f"/agents/{slug}/versions", headers=hdr(A))).json()["versions"][0]["id"]
    r = await c.get(base(A) + f"/agent-versions/{vid}/summary", headers=hdr(A))
    assert r.status_code == 200, r.text
    body = r.json()
    check_response("versionSummary", body)
    fx = json.loads((FIX / f"version-summary.{slug}.json").read_text())
    for k in fx:
        if k not in ("version_id", "state"):  # ids and lifecycle state are data, everything else is the contract
            assert body[k] == fx[k], k
    text = json.dumps(body).lower()
    assert "instructions" not in body and "skills" not in body and "rules" not in body
    defn = builtin_path(slug).read_text(encoding="utf-8")
    assert "You are" not in json.dumps(body) or "You are" not in defn  # no prompt text leaks into the summary


async def test_summary_of_a_version_without_routing_or_display(c, pool):
    repo = AgentBuilderRepository(pool, A)
    v = await repo.import_definition(definition(output={"json_schema": {"type": "object", "properties": {"a": {"type": "string"}}}}), publish=False)
    body = (await c.get(base(A) + f"/agent-versions/{v['id']}/summary", headers=hdr(A))).json()
    assert body["routing"] is None and body["display"]["tab_title"] is None and body["state"] == "draft"
    assert body["inputs"] == {"accepts_files": False, "documents": False, "fields": []}
    assert (await c.get(base(A) + "/agent-versions/not-a-uuid/summary", headers=hdr(A))).status_code == 422
    assert (await c.get(base(A) + "/agent-versions/00000000-0000-4000-8000-000000000000/summary", headers=hdr(A))).status_code == 404


# ------------------------------------------------------------------ tenant isolation
async def test_tenants_see_only_their_own_agents_and_versions(c, pool):
    await install(c, A)
    assert (await c.get(base(B) + "/agents", headers=hdr(B))).json() == {"agents": []}
    assert (await c.get(base(B) + "/agents/document-preparation", headers=hdr(B))).status_code == 404
    vid = (await c.get(base(A) + "/agents/document-preparation", headers=hdr(A))).json()["current_version_id"]
    assert (await c.get(base(B) + f"/agent-versions/{vid}/summary", headers=hdr(B))).status_code == 404  # B cannot read A's version by id
    assert (await c.get(base(A) + "/agents", headers=hdr(B))).status_code == 403                          # tenant_admin of B cannot address A
    assert (await c.get(base(A) + "/agents", headers=hdr(A, "workflow_engine"))).status_code == 403
    assert (await c.get(base(A) + "/agents", headers=hdr(B, "staff"))).status_code == 200                 # staff may, tenant from the path


# ------------------------------------------------------------------ import
DEF_YAML = """
agent: imported-toy
name: Imported Toy
instructions: Summarize.
output:
  json_schema:
    type: object
    properties:
      summary: {type: string, x-display: {layout: text, sparkle: true}}
    required: [summary]
"""


async def test_import_creates_a_draft_and_never_publishes(c, pool):
    r = await c.post(base(A) + "/agents/import", json={"definition": DEF_YAML, "format": "yaml"}, headers=hdr(A, "tenant_user", "edit"))
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["version"]["state"] == "draft" and body["version"]["number"] == 1 and body["version"]["published_at"] is None
    assert body["warnings"] == ["output.json_schema.summary: unknown x-display hint 'sparkle' (ignored)"]
    repo = AgentBuilderRepository(pool, A)
    assert (await repo.find_agent_by_slug("imported-toy"))["current_version_id"] is None
    assert (await c.get(base(A) + "/agents", headers=hdr(A))).json() == {"agents": []}  # a draft is not in the published list
    again = await c.post(base(A) + "/agents/import", json={"definition": DEF_YAML.replace("Summarize.", "Summarize more.")}, headers=hdr(A))
    assert again.status_code == 201 and again.json()["version"]["number"] == 1  # the single draft is overwritten
    as_object = await c.post(base(A) + "/agents/import", json={"definition": {"agent": "imported-toy", "instructions": "X"}}, headers=hdr(A))
    assert as_object.status_code == 201


async def test_import_needs_edit_and_reports_path_qualified_errors(c):
    assert (await c.post(base(A) + "/agents/import", json={"definition": DEF_YAML}, headers=hdr(A, "tenant_user", "view"))).status_code == 403
    bad = DEF_YAML.replace("layout: text", "layout: carousel")
    r = await c.post(base(A) + "/agents/import", json={"definition": bad}, headers=hdr(A))
    assert r.status_code == 422
    issues = r.json()["detail"]["issues"]
    assert any("output.json_schema.summary" in i["message"] or "carousel" in i["message"] or "layout" in i["message"] for i in issues), issues
    r = await c.post(base(A) + "/agents/import", json={"definition": "agent: Bad Slug\ninstructions: x"}, headers=hdr(A))
    assert r.status_code == 422 and r.json()["detail"]["issues"][0]["path"] == "agent"
    for body in ({}, {"definition": ""}, {"definition": 5}, {"definition": "agent: x", "format": "toml"}, {"definition": "agent: x", "extra": 1}):
        assert (await c.post(base(A) + "/agents/import", json=body, headers=hdr(A))).status_code == 422


# ------------------------------------------------------------------ workflow_engine runs are abandoned sooner
async def test_engine_runs_use_the_shorter_stale_limit(pool):
    repo = AgentBuilderRepository(pool, A)
    v = await repo.import_definition(definition(), publish=True)
    vid = v["id"]
    engine, _ = await repo.create_run(vid, input_refs={"actor_role": "workflow_engine"})
    person, _ = await repo.create_run(vid, input_refs={"actor_role": "tenant_admin"})
    plain, _ = await repo.create_run(vid)
    await pool.execute("UPDATE agents.run SET started_at = now() - interval '20 minutes'")
    abandoned = await repo.abandon_stale_runs(3600, engine_older_than_s=900)
    assert abandoned == [str(engine["id"])]
    assert (await repo.get_run(str(engine["id"])))["error"].startswith("abandoned: no result was recorded within 900 seconds")
    assert (await repo.get_run(str(person["id"])))["status"] == "running" and (await repo.get_run(str(plain["id"])))["status"] == "running"
    assert await repo.abandon_stale_runs(3600) == []  # no engine limit given: every run uses the general one
    await pool.execute("UPDATE agents.run SET started_at = now() - interval '2 hours' WHERE status = 'running'")
    assert len(await repo.abandon_stale_runs(3600, engine_older_than_s=900)) == 2


# ------------------------------------------------------------------ run envelope from the database
async def test_run_record_envelope_carries_display_after_install(c, pool, monkeypatch):
    await install(c)
    repo = AgentBuilderRepository(pool, A)
    agent = await repo.find_agent_by_slug("document-preparation")
    run, _ = await repo.create_run(str(agent["current_version_id"]))
    out = {"status": "needs_ocr", "summary": "Only a scan.", "spec_doc_id": None, "documents": [], "rfq": {"project_name": "P", "customer_name": "C"},
           "needs_ocr": [], "unreadable": [], "warnings": []}
    await repo.finish_run(str(run["id"]), status="succeeded", outcome="NEEDS_OCR", output=out)
    rec = (await c.get(base(A) + f"/agent-runs/{run['id']}", headers=hdr(A, "workflow_engine"))).json()
    d = rec["run"]["display"]
    assert d["tab_title"] == "Documents" and d["summary"] == "Only a scan." and d["insight"] == "Only a scan." and d["project"] == "P" and d["party"] == "C"
    assert d["chip"] == {"label": "Needs OCR", "tone": "warning"}
    check_response("runRecord", rec)
