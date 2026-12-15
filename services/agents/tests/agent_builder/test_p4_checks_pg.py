"""P4-4 checks editor over HTTP on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): save through the draft API,
builder round trip, validation, publish check, tester on a past run / pasted output, permissions, contract fixtures."""
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api, checks_api, draft_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import definition

pytestmark = needs_db
A = "11111111-1111-1111-1111-111111111111"
FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "checks"
SCHEMA = {"type": "object", "properties": {
    "decision": {"type": "string"}, "freight": {"type": "number"},
    "orders": {"type": "array", "items": {"type": "object", "properties": {
        "lines": {"type": "array", "items": {"type": "object", "properties": {
            "code": {"type": "string"}, "category": {"type": "string"}, "qty": {"type": "number"}}}}}}}}}
SUM_EQ = {"v": 1, "template": "sum_equals", "scope": {"path": "orders[]", "quantifier": "every"}, "params": {
    "left": {"kind": "sum", "array": "item.lines", "field": "qty", "where": [{"field": "each.category", "op": "eq", "value": "operator"}]},
    "right": {"kind": "sum", "array": "item.lines", "field": "qty", "where": [{"field": "each.category", "op": "eq", "value": "clutch"}]}}}
BAD_OUT = {"decision": "ok", "freight": 375, "orders": [{"lines": [{"code": "A", "category": "operator", "qty": 2}, {"code": "B", "category": "clutch", "qty": 1}]}]}
GOOD_OUT = {"decision": "ok", "freight": 375, "orders": [{"lines": [{"code": "A", "category": "operator", "qty": 2}, {"code": "B", "category": "clutch", "qty": 2}]}]}


def hdr(role="tenant_admin", perms=None):
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": "admin@example.com", "X-Tenant-Id": A}
    if perms is not None:
        h["X-Actor-Perms"] = perms
    return h


BASE = f"/internal/agent-builder/tenants/{A}/agents/toy/draft"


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
    for r in (run_api.router, catalog_api.router, draft_api.router, checks_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


async def make_live(pool):
    repo = AgentBuilderRepository(pool, A)
    d = definition(tools=["submit_output"], output={"json_schema": SCHEMA, "routing": {"field": "decision", "map": {"ok": "DONE"}}})
    v = await repo.import_definition(d, created_by="seed@example.com", publish=False, note="Imported")
    await repo.publish_version(v["id"], meta={"published_by": "seed@example.com", "publish_evidence": {"gate": "test"}})
    return repo


async def etag(c):
    return (await c.get(BASE, headers=hdr())).json()["etag"]


async def save(c, checks, tag=None, **kw):
    return await c.put(BASE + "/sections/checks", json={"value": checks, "etag": tag or await etag(c)}, headers=hdr(**kw))


async def test_save_builder_checks_round_trips_and_goes_live(c, pool):
    await make_live(pool)
    r = await save(c, [{"name": "Clutch per operator", "severity": "error", "builder": SUM_EQ},
                       {"name": "Freight allowed", "severity": "warn", "message": "Freight must be 0, 375 or 450.",
                        "builder": {"v": 1, "template": "value_in_list", "params": {"field": "output.freight", "values": [0, 375, 450]}}},
                       {"id": "ADV-1", "severity": "error", "expect": "orders.all(o, size(o.lines) > 0)", "message": "Each order needs lines.", "explanation": "Orders cannot be empty."}])
    assert r.status_code == 200 and r.json()["outcome"] == "published" and r.json()["live"] is True, r.text
    ed = (await c.get(BASE + "/checks/editor", headers=hdr())).json()
    by = {x["id"]: x for x in ed["checks"]}
    assert set(by) == {"CLUTCH-PER-OPERATOR", "FREIGHT-ALLOWED", "ADV-1"}
    assert by["CLUTCH-PER-OPERATOR"]["builder"] == SUM_EQ and by["CLUTCH-PER-OPERATOR"]["expect"].startswith("output.orders.all(row1,")
    assert by["CLUTCH-PER-OPERATOR"]["plain"]["kind"] == "builder" and "must equal" in by["CLUTCH-PER-OPERATOR"]["plain"]["text"]
    assert by["FREIGHT-ALLOWED"]["severity"] == "warn" and by["ADV-1"]["plain"] == {"kind": "advanced", "text": "Orders cannot be empty.", "source": "saved"}
    assert len(ed["templates"]) == 11 and {f["path"] for f in ed["fields"]} >= {"orders[]", "orders[].lines[].qty", "freight"}
    # the section read returns the same checks and the diff against the previous version names them
    assert (await c.get(BASE + "/sections/checks", headers=hdr())).json()["writable"] is True
    d = (await c.get(BASE + "/diff", headers=hdr())).json()
    assert d["checks"]["added"] == ["CLUTCH-PER-OPERATOR", "FREIGHT-ALLOWED", "ADV-1"] and d["changed"] is True
    # saving the same list again changes nothing
    assert (await save(c, ed["checks"])).json()["outcome"] == "unchanged"


async def test_invalid_checks_are_refused_with_plain_paths_and_nothing_is_stored(c, pool):
    await make_live(pool)
    tag = await etag(c)
    r = await save(c, [{"id": "A", "expect": "orders.all(o, o.lins.all(l, l.qty > 0))"}], tag)
    assert r.status_code == 422 and r.json()["detail"]["error"] == "invalid"
    assert r.json()["detail"]["issues"][0]["path"] == "checks[0].expect" and "lines" in r.json()["detail"]["issues"][0]["message"]
    r = await save(c, [{"id": "A", "expect": "freight >"}], tag)
    assert r.status_code == 422
    r = await save(c, [{"name": "x", "builder": {"v": 1, "template": "value_in_list", "params": {"field": "output.frieght", "values": [1]}}}], tag)
    assert r.status_code == 422 and r.json()["detail"]["issues"][0]["path"] == "checks[0].builder" and "freight" in r.json()["detail"]["issues"][0]["message"]
    r = await save(c, [{"name": "x", "builder": {"v": 1, "template": "nope", "params": {}}}], tag)
    assert r.status_code == 422 and r.json()["detail"]["issues"][0]["path"] == "checks[0].builder.template"
    assert await etag(c) == tag  # nothing written
    assert (await save(c, [{"id": "A", "expect": "true"}], "v1-stale")).status_code == 409


async def test_unknown_rule_id_or_table_is_a_publish_check_the_edit_is_kept_as_draft(c, pool):
    await make_live(pool)
    r = await save(c, [{"id": "R", "expect": "has_rule(output, 'NOPE-1')"}, {"id": "T", "expect": "has_row('no-table', 'x')"}])
    assert r.status_code == 200 and r.json()["outcome"] == "draft" and r.json()["needs"] == "fixes"
    issues = " ".join(r.json()["publish_blocked"]["issues"])
    assert "NOPE-1" in issues and "no-table" in issues


async def test_compile_preview(c, pool):
    await make_live(pool)
    r = (await c.post(BASE + "/checks/compile", json={"builder": SUM_EQ}, headers=hdr())).json()
    assert r["ok"] and r["expect"].startswith("output.orders.all(") and r["summary"].startswith("For every row of orders")
    r = (await c.post(BASE + "/checks/compile", json={"builder": {"v": 1, "template": "value_in_list", "params": {"field": "output.freigt", "values": [1]}}}, headers=hdr())).json()
    assert r["ok"] is False and r["issues"]
    r = (await c.post(BASE + "/checks/compile", json={"builder": {"v": 1, "template": "at_most", "params": {}}}, headers=hdr())).json()
    assert r["ok"] is False and r["issues"][0]["path"] == "params.measure"


async def test_tester_on_pasted_output_and_a_past_run_explains_which_values_failed(c, pool):
    repo = await make_live(pool)
    chk = {"name": "Clutch per operator", "builder": SUM_EQ}
    bad = (await c.post(BASE + "/checks/test", json={"check": chk, "output": BAD_OUT}, headers=hdr())).json()
    assert bad["valid"] and bad["outcome"] == "failed" and bad["passed"] is False
    assert "orders #1" in bad["explanation"] and "= 2" in bad["explanation"] and "= 1" in bad["explanation"]
    row = bad["evidence"][0]
    assert row["where"] == "orders #1" and [v["value"] for v in row["values"]] == [2, 1]
    good = (await c.post(BASE + "/checks/test", json={"check": chk, "output": GOOD_OUT}, headers=hdr())).json()
    assert good["outcome"] == "passed" and good["passed"] is True
    # advanced check: referenced top-level values are shown
    adv = (await c.post(BASE + "/checks/test", json={"check": {"id": "F", "expect": "freight in [0, 450]"}, "output": BAD_OUT}, headers=hdr())).json()
    assert adv["outcome"] == "failed" and adv["evidence"][0]["values"] == [{"label": "freight", "value": 375}]
    # a not-yet-valid check is reported, not an HTTP error
    inv = (await c.post(BASE + "/checks/test", json={"check": {"id": "X", "expect": "orders.all(o, o.nope)"}, "output": BAD_OUT}, headers=hdr())).json()
    assert inv["valid"] is False and inv["issues"]
    # a past run
    agent = await repo.find_agent_by_slug("toy")
    ver = await repo.get_version(str(agent["current_version_id"]))
    run, _ = await repo.create_run(str(ver["id"]), instance_id="inst-1")
    await repo.finish_run(str(run["id"]), status="succeeded", outcome="DONE", output=BAD_OUT)
    ok = (await c.post(BASE + "/checks/test", json={"check": chk, "run_id": str(run["id"])}, headers=hdr())).json()
    assert ok["outcome"] == "failed" and ok["sample"]["kind"] == "run" and ok["sample"]["agent_version"] == 1
    samples = (await c.get(BASE + "/checks/samples", headers=hdr())).json()
    assert [r["id"] for r in samples["runs"]] == [str(run["id"])] and samples["test_cases"] == []
    nope = (await c.post(BASE + "/checks/test", json={"check": chk, "run_id": "00000000-0000-4000-8000-000000000999"}, headers=hdr())).json()
    assert nope["sample_problem"] and nope["passed"] is False
    two = (await c.post(BASE + "/checks/test", json={"check": chk, "run_id": str(run["id"]), "output": GOOD_OUT}, headers=hdr())).json()
    assert two["sample_problem"]


async def test_permissions_and_unknown_agent(c, pool):
    await make_live(pool)
    assert (await c.get(BASE + "/checks/editor", headers=hdr(role="tenant_user", perms="view"))).status_code == 403
    assert (await c.post(BASE + "/checks/test", json={"check": {"id": "a", "expect": "true"}, "output": {}}, headers=hdr(role="tenant_user", perms="view"))).status_code == 403
    assert (await c.get(f"/internal/agent-builder/tenants/{A}/agents/nope/draft/checks/editor", headers=hdr())).status_code == 404


async def test_write_contract_fixtures_when_asked(c, pool):
    import os
    import re

    if not os.environ.get("P4_WRITE_FIXTURES"):
        for p in FIX.glob("*.json"):
            json.loads(p.read_text(encoding="utf-8"))
        return
    ids: dict[str, str] = {}

    def out(name, obj):
        text = json.dumps(obj, indent=2, ensure_ascii=False)
        text = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", lambda m: ids.setdefault(m.group(0), f"00000000-0000-4000-8000-{len(ids) + 1:012d}"), text)
        text = re.sub(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:\+00:00|Z)", "2026-11-16T09:30:00+00:00", text)
        FIX.mkdir(parents=True, exist_ok=True)
        (FIX / name).write_text(text + "\n", encoding="utf-8")

    repo = await make_live(pool)
    r = await save(c, [{"name": "Clutch per operator", "builder": SUM_EQ}, {"id": "ADV-1", "expect": "orders.all(o, size(o.lines) > 0)", "explanation": "Orders cannot be empty."}])
    out("save.response.json", r.json())
    out("editor.get.json", (await c.get(BASE + "/checks/editor", headers=hdr())).json())
    out("compile.request.json", {"builder": SUM_EQ})
    out("compile.response.json", (await c.post(BASE + "/checks/compile", json={"builder": SUM_EQ}, headers=hdr())).json())
    out("test.request.json", {"check": {"name": "Clutch per operator", "builder": SUM_EQ}, "output": BAD_OUT})
    out("test.response.failed.json", (await c.post(BASE + "/checks/test", json={"check": {"name": "Clutch per operator", "builder": SUM_EQ}, "output": BAD_OUT}, headers=hdr())).json())
    out("test.response.passed.json", (await c.post(BASE + "/checks/test", json={"check": {"name": "Clutch per operator", "builder": SUM_EQ}, "output": GOOD_OUT}, headers=hdr())).json())
    out("samples.get.json", (await c.get(BASE + "/checks/samples", headers=hdr())).json())
    out("error.invalid.json", (await save(c, [{"id": "A", "expect": "orders.all(o, o.lins.all(l, l.qty > 0))"}])).json())
