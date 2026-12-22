"""P4-3 knowledge / tables / rules editor on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): revisions, ETag, rollback,
diff, gate, permissions, tenant isolation, audit, derive_variant test, documents."""
import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api, data_api, draft_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.test_p4_draft_pg import A, B, SLUG, _Pools, hdr, make_live, toy

pytestmark = needs_db


def base(t=A):
    return f"/internal/agent-builder/tenants/{t}/agents/{SLUG}/data"


@pytest.fixture
async def c(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_save_requires_evaluation", False, raising=False)
    app = FastAPI()
    for r in (run_api.router, catalog_api.router, draft_api.router, data_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def agent_def():
    d = toy()
    d["tools"] = ["submit_output", "load_skill", "search_rules", "get_rule"]
    return d


COLS = [{"name": "Code", "type": "text"}, {"name": "Price CAD", "type": "money"}, {"name": "Status", "type": "text"}, {"name": "Category", "type": "text"}]


async def mk_table(c, name="prices", rows=None, **kw):
    body = {"name": name, "columns": COLS, "key_columns": ["Code"], "rows": rows if rows is not None else [{"Code": "A1", "Price CAD": "10.50", "Category": "part"}]}
    r = await c.post(base() + "/tables", json=body, headers=hdr(**kw))
    assert r.status_code == 200, r.text
    return r.json()


async def agent_view(c):
    return (await c.get(f"/internal/agent-builder/tenants/{A}/agents/{SLUG}/draft", headers=hdr())).json()


async def test_create_table_is_live_attached_and_found_by_lookup(c, pool):
    await make_live(pool, definition_dict=agent_def())
    out = await mk_table(c)
    assert out["outcome"] == "published" and out["etag"] == "r1" and out["table"]["row_count"] == 1 and out["agent"]["live"] is True
    t = out["table"]
    assert t["columns"][1] == {"name": "Price CAD", "type": "money"} and t["uses"]["declared"] is True and t["rows"][0]["Price CAD"] == 10.5
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    got = await repo.lookup(aid, "prices", "a1")
    assert got["row"]["Price CAD_cents"] == 1050 and got["row"]["price_cad_cents"] == 1050
    tables = (await agent_view(c))["sections"]["tables"]
    assert [x["name"] for x in tables] == ["prices"] and tables[0]["active_revision"] == 1
    # the same name again is refused
    r = await c.post(base() + "/tables", json={"name": "prices", "columns": COLS, "key_columns": ["Code"]}, headers=hdr())
    assert r.status_code == 409 and r.json()["detail"]["error"] == "name_exists"


async def test_create_fills_a_name_the_definition_lists_without_data(c, pool):
    # An imported definition names its table and rule set; their rows come afterwards.
    d = agent_def()
    d["resources"] = [{"name": "book", "kind": "table", "revision": "latest-active"}]
    d["rulebooks"] = [{"name": "rules", "revision": "latest-active"}]
    await make_live(pool, definition_dict=d)
    h = hdr()
    ov = (await c.get(base() + "/overview", headers=h)).json()
    assert [(x["name"], x.get("missing"), x["rows"]) for x in ov["tables"]] == [("book", True, 0)]
    assert [(x["name"], x.get("missing"), x["rows"]) for x in ov["rule_sets"]] == [("rules", True, 0)]
    # the other kind's name is still taken
    r = await c.post(base() + "/tables", json={"name": "rules", "columns": COLS, "key_columns": ["Code"]}, headers=h)
    assert r.status_code == 409 and r.json()["detail"]["error"] == "name_exists"
    out = await mk_table(c, name="book")
    assert out["outcome"] == "published" and out["table"]["row_count"] == 1 and out["table"]["uses"]["declared"] is True
    r = await c.post(base() + "/rules", json={"name": "rules", "rows": [{"id": "R1", "when": "price differs", "then": "flag it"}]}, headers=h)
    assert r.status_code == 200, r.text
    ov = (await c.get(base() + "/overview", headers=h)).json()
    assert [(x["name"], x.get("missing"), x["rows"]) for x in ov["tables"]] == [("book", None, 1)]
    assert [(x["name"], x.get("missing"), x["rows"]) for x in ov["rule_sets"]] == [("rules", None, 1)]
    # listed once, not twice
    assert [x["name"] for x in (await agent_view(c))["sections"]["tables"]] == ["book"]
    # now it has data: the same name again is refused
    r = await c.post(base() + "/tables", json={"name": "book", "columns": COLS, "key_columns": ["Code"]}, headers=h)
    assert r.status_code == 409 and r.json()["detail"]["error"] == "name_exists"


async def test_row_ops_make_new_immutable_revisions_and_old_ones_stay(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c)
    h = hdr()
    r = await c.post(base() + "/tables/prices/rows", json={"etag": "r1", "note": "price change", "ops": [
        {"op": "update", "key": "a1", "values": {"Price CAD": "12.00"}}, {"op": "add", "values": {"Code": "B2", "Price CAD": 3}},
        {"op": "duplicate", "key": "A1", "values": {"Code": "A1-copy"}}, {"op": "duplicate", "key": "B2"}]}, headers=h)
    assert r.status_code == 200, r.text
    t = r.json()["table"]
    assert r.json()["etag"] == "r2" and [x["Code"] for x in t["rows"]] == ["A1", "A1-copy", "B2", "B2 copy"] and t["rows"][0]["Price CAD"] == 12
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    assert (await repo.lookup(aid, "prices", "A1"))["row"]["Price CAD_cents"] == 1200          # the agent reads the latest active revision
    assert (await repo.lookup(aid, "prices", "A1", revision=1))["row"]["Price CAD_cents"] == 1050  # the old one is untouched
    hist = (await c.get(base() + "/tables/prices/history", headers=h)).json()
    assert [(x["revision"], x["state"]) for x in hist["revisions"]] == [(2, "live"), (1, "older")] and hist["revisions"][0]["note"] == "price change"
    d = (await c.get(base() + "/tables/prices/diff", headers=h)).json()
    assert d["summary"] == "3 added, 0 removed, 1 changed" and d["changed_rows"]["items"][0]["changes"][0]["after"] == 12
    r = await c.post(base() + "/tables/prices/rows", json={"etag": "r2", "ops": [{"op": "delete", "key": "B2 copy"}, {"op": "delete", "key": "A1-copy"}]}, headers=h)
    assert r.json()["table"]["row_count"] == 2
    r = await c.post(base() + "/tables/prices/rows", json={"etag": "r3", "ops": [{"op": "update", "key": "ZZ", "values": {}}]}, headers=h)
    assert r.status_code == 422 and "No row has the key" in r.json()["detail"]["issues"][0]["message"]


async def test_stale_etag_missing_etag_and_invalid_save_write_nothing(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c)
    h = hdr()
    ok = await c.put(base() + "/tables/prices", json={"etag": "r1", "rows": [{"Code": "A1", "Price CAD": 1}]}, headers=h)
    assert ok.status_code == 200
    stale = await c.put(base() + "/tables/prices", json={"etag": "r1", "rows": [{"Code": "A1", "Price CAD": 2}]}, headers=h)
    assert stale.status_code == 409 and stale.json()["detail"] == {**stale.json()["detail"], "error": "stale_etag", "current_etag": "r2"}
    assert (await c.put(base() + "/tables/prices", json={"rows": []}, headers=h)).status_code == 422
    via_header = await c.put(base() + "/tables/prices", json={"rows": [{"Code": "A1", "Price CAD": 5}]}, headers={**h, "If-Match": '"r2"'})
    assert via_header.status_code == 200
    bad = await c.put(base() + "/tables/prices", json={"etag": "r3", "rows": [{"Code": "A", "Price CAD": "x"}, {"Code": "a"}]}, headers=h)
    assert bad.status_code == 422 and bad.json()["detail"]["error"] == "invalid" and len(bad.json()["detail"]["issues"]) == 2
    assert (await c.get(base() + "/tables/prices", headers=h)).json()["etag"] == "r3"


async def test_paste_preview_apply_modes_and_rollback(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c)
    h = hdr()
    p = await c.post(base() + "/tables/prices/paste", json={"text": "Code\tPrice CAD\nA1\t$11\nC3\t7.25\nC3\t1"}, headers=h)
    assert p.status_code == 200 and p.json()["ok"] is False and "already used" in p.json()["issues"][0]["message"]
    p = await c.post(base() + "/tables/prices/paste", json={"text": "Code\tPrice CAD\nA1\t$11\nC3\t7.25", "mode": "upsert"}, headers=h)
    assert p.json()["ok"] and p.json()["added"] == 1 and p.json()["applied"] is False
    p = await c.post(base() + "/tables/prices/paste", json={"text": "Code\tPrice CAD\nA1\t$11\nC3\t7.25", "apply": True, "mode": "append", "etag": "r1"}, headers=h)
    assert p.status_code == 422  # A1 exists: append refuses a key that exists
    p = await c.post(base() + "/tables/prices/paste", json={"text": "Code\tPrice CAD\nA1\t$11\nC3\t7.25", "apply": True, "mode": "upsert", "etag": "r1"}, headers=h)
    assert p.status_code == 200 and p.json()["updated"] == 1 and p.json()["added"] == 1 and p.json()["etag"] == "r2"
    rb = await c.post(base() + "/tables/prices/rollback", json={"revision": 1, "etag": "r2"}, headers=h)
    assert rb.status_code == 200 and rb.json()["etag"] == "r3" and rb.json()["rolled_back_from"] == 1
    t = rb.json()["table"]
    assert [x["Code"] for x in t["rows"]] == ["A1"] and t["rows"][0]["Price CAD"] == 10.5
    hist = (await c.get(base() + "/tables/prices/history", headers=h)).json()["revisions"]
    assert hist[0]["source"] == "rollback" and hist[0]["rolled_back_from"] == 1 and len(hist) == 3
    rows = (await c.get(base() + "/tables/prices/rows?q=a1", headers=h)).json()
    assert rows["total"] == 1 and "_row" not in rows["rows"][0]


async def test_rules_roundtrip_rollback_and_prose_carried_over(c, pool):
    await make_live(pool, definition_dict=agent_def())
    h = hdr()
    r = await c.post(base() + "/rules", json={"name": "rulebook", "rows": [{"id": "R1", "category": "Price", "when": "price differs", "then": "flag it", "severity": "review", "authority": "Contract"}]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["rules"]["uses"]["declared"] is True
    dup = await c.put(base() + "/rules/rulebook", json={"etag": "r1", "rows": [{"id": "R1", "then": "a"}, {"id": "r1", "then": "b"}]}, headers=h)
    assert dup.status_code == 422 and "already used by rule 1" in dup.json()["detail"]["issues"][0]["message"]
    r = await c.post(base() + "/rules/rulebook/rows", json={"etag": "r1", "ops": [{"op": "add", "values": {"id": "R2", "when": "x", "then": "y", "severity": "block"}}]}, headers=h)
    assert r.json()["etag"] == "r2" and [x["id"] for x in r.json()["rules"]["rows"]] == ["R1", "R2"]
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    rb = await repo.get_active_rulebook(aid, "rulebook")
    assert rb["revision"] == 2 and (await repo.get_rule(rb["id"], "R2"))["severity"] == "block"
    assert (await repo.get_rule(rb["id"], "R1"))["extra"]["authority"] == "Contract"
    chunks = (await c.get(base() + "/documents/rulebook/revisions/2/chunks", headers=h)).json()
    assert chunks["total"] >= 1 and "Rule R1" in chunks["chunks"][0]["text"]
    back = await c.post(base() + "/rules/rulebook/rollback", json={"revision": 1, "etag": "r2"}, headers=h)
    assert back.status_code == 200 and [x["id"] for x in back.json()["rules"]["rows"]] == ["R1"]
    d = (await c.get(base() + "/rules/rulebook/diff?from=1&to=2", headers=h)).json()
    assert d["summary"] == "1 added, 0 removed, 0 changed"


async def test_delete_and_rename_table_keep_history(c, pool):
    d = agent_def()
    d["instructions"] = "Look in prices for codes."
    await make_live(pool, definition_dict=d)
    await mk_table(c)
    h = hdr()
    ren = await c.post(base() + "/tables/prices/rename", json={"new_name": "price-book"}, headers=h)
    assert ren.status_code == 200, ren.text
    assert ren.json()["still_mentioned_in"] == ["instructions"] and ren.json()["table"]["uses"]["declared"] is True
    assert [x["name"] for x in (await agent_view(c))["sections"]["tables"]] == ["price-book"]
    assert (await c.delete(base() + "/tables/price-book", headers=h)).status_code == 422  # etag required
    gone = await c.delete(base() + "/tables/price-book", headers={**h, "If-Match": "r1"})
    assert gone.status_code == 200 and gone.json()["removed"] is True
    assert (await agent_view(c))["sections"]["tables"] == []
    assert (await c.get(base() + "/tables/price-book/history", headers=h)).status_code == 200  # revisions kept
    assert "price-book" not in [x["name"] for x in (await c.get(base() + "/overview", headers=h)).json()["tables"]]


@pytest.mark.parametrize("listed_in", ["rulebooks", "resources"])
async def test_delete_rule_set_leaves_the_list_and_keeps_history(c, pool, listed_in):
    d = agent_def()
    d[listed_in] = [{"name": "test", "revision": "latest-active", **({"kind": "rulebook"} if listed_in == "resources" else {})}]
    await make_live(pool, definition_dict=d)
    h = hdr()
    for name in ("test", "kept"):
        assert (await c.post(base() + "/rules", json={"name": name, "rows": []}, headers=h)).status_code == 200

    async def listed():
        return [x["name"] for x in (await c.get(base() + "/overview", headers=h)).json()["rule_sets"]]

    assert await listed() == ["kept", "test"]
    assert (await c.delete(base() + "/rules/test", headers=h)).status_code == 422  # etag required
    assert (await c.delete(base() + "/rules/test", headers={**h, "If-Match": "r9"})).status_code == 409
    gone = await c.delete(base() + "/rules/test", headers={**h, "If-Match": "r1"})
    assert gone.status_code == 200 and gone.json()["removed"] is True and gone.json()["agent"]["changed"] is True
    assert await listed() == ["kept"]
    assert (await c.get(base() + "/rules/test/history", headers=h)).status_code == 200  # revisions kept
    # the name can be used again
    assert (await c.post(base() + "/rules", json={"name": "test", "rows": []}, headers=h)).status_code == 200
    assert await listed() == ["kept", "test"]


async def test_gate_on_keeps_a_draft_revision_until_published(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c)
    h = hdr()
    assert (await c.put(f"/internal/agent-builder/tenants/{A}/agents/{SLUG}/draft/settings", json={"evaluation_gate": True}, headers=h)).status_code == 200
    r = await c.put(base() + "/tables/prices", json={"etag": "r1", "rows": [{"Code": "A1", "Price CAD": 99}]}, headers=h)
    assert r.status_code == 200 and r.json()["outcome"] == "draft" and r.json()["live"] is False and r.json()["needs"] == "evaluation"
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    assert (await repo.lookup(aid, "prices", "A1"))["row"]["Price CAD_cents"] == 1050  # the agent still reads revision 1
    t = (await c.get(base() + "/tables/prices", headers=h)).json()
    assert t["has_draft"] is True and t["rows"][0]["Price CAD"] == 99 and t["active_revision"] == 1
    pub = await c.post(base() + "/tables/prices/publish", json={"revision": 2}, headers=h)
    assert pub.status_code == 200 and pub.json()["live"] is True
    assert (await repo.lookup(aid, "prices", "A1"))["row"]["Price CAD_cents"] == 9900
    assert (await c.post(base() + "/tables/prices/publish", json={"revision": 9}, headers=h)).status_code == 404


async def test_permissions_tenant_isolation_and_audit(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c)
    assert (await c.get(base() + "/tables", headers=hdr(role="tenant_user", perms="view"))).status_code == 403
    assert (await c.post(base() + "/tables", json={"name": "x", "columns": COLS, "key_columns": ["Code"]}, headers=hdr(role="tenant_user", perms="view,create"))).status_code == 403
    assert (await c.get(base() + "/tables", headers=hdr(role="tenant_user", perms="view,edit"))).status_code == 200
    assert (await c.get(base(B) + "/tables", headers=hdr(B))).status_code == 404  # tenant B has no such agent
    await make_live(pool, tenant=B, definition_dict=agent_def())
    assert (await c.get(base(B) + "/tables/prices", headers=hdr(B))).status_code == 404  # and none of A's data
    audit = (await c.get(f"/internal/agent-builder/tenants/{A}/agents/{SLUG}/draft/audit", headers=hdr())).json()["entries"]
    row = next(e for e in audit if (e["section"] or "").startswith("table:prices"))
    assert row["actor"] == "admin@example.com" and row["detail"]["revision"] == 1 and row["outcome"] == "published"
    assert (await c.get(base() + "/tables/nope", headers=hdr())).status_code == 404
    assert (await c.post(base() + "/tables", json={"name": "bad name", "columns": COLS, "key_columns": ["Code"]}, headers=hdr())).status_code == 422


async def test_variant_template_table_form_preview_and_test(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await mk_table(c, "prices", rows=[{"Code": "40-HD", "Price CAD": "50", "Status": "OK", "Category": "clutch"}, {"Code": "40-STD", "Price CAD": 30, "Category": "clutch"}])
    h = hdr()
    form = {"key": "V2-1", "variant": 2, "order": 1, "title": "Heavy duty", "rule_ids": ["RT-1"], "action": "replace", "applies_when": {"facts_true": ["heavy"]},
            "built_from": {"category": "clutch", "code_pattern": r"^(?P<size>\d+)-STD$"}, "add_codes": ["{size}-HD"], "add_category": "clutch", "remove_category": "clutch",
            "no_option_text": "No heavy option."}
    pv = (await c.post(base() + "/variant-rules/preview", json={"form": form}, headers=h)).json()
    assert pv["ok"] and "replace the clutch lines with {size}-HD" in pv["summary"] and pv["row"]["requires_facts"] == "heavy"
    created = await c.post(base() + "/tables", json={"name": "variants", "template": "variant_rules", "rows": [pv["row"]]}, headers=h)
    assert created.status_code == 200, created.text
    t = created.json()["table"]
    assert t["template"] == "variant_rules" and t["summaries"][0].startswith("Option 2, step 1 - Heavy duty")
    bad = await c.put(base() + "/tables/variants", json={"etag": "r1", "rows": [{**pv["row"], "target_codes": "{nope}-HD"}]}, headers=h)
    assert bad.status_code == 422 and "does not capture 'nope'" in bad.json()["detail"]["issues"][0]["message"]
    cols = await c.put(base() + "/tables/variants", json={"etag": "r1", "columns": [{"name": "key", "type": "text"}], "key_columns": ["key"]}, headers=h)
    assert cols.status_code == 422 and "follows a template" in cols.json()["detail"]["issues"][0]["message"]
    test = {"table": "variants", "price_table": "prices", "variant": 2, "lines_text": "40-STD\tclutch\t2\t30\nFRT\tfreight\t1\t5", "facts": {"heavy": True}}
    ok = (await c.post(base() + "/variant-rules/test", json=test, headers=h)).json()
    assert ok["status"] == "generated" and ok["rule_ids"] == ["RT-1"] and [l["code"] for l in ok["lines"]] == ["FRT", "40-HD"] and ok["lines"][1]["qty"] == 2
    no = (await c.post(base() + "/variant-rules/test", json={**test, "facts": {}}, headers=h)).json()
    assert no["status"] == "no_valid_option" and no["reason"] == "No heavy option." and "heavy" in no["skipped_readable"][0]["why"] and no["skipped_readable"][0]["title"] == "Heavy duty"
    unsaved = (await c.post(base() + "/variant-rules/test", json={**test, "table": None, "rows": [{**pv["row"], "requires_facts": ""}], "facts": {}}, headers=h)).json()
    assert unsaved["status"] == "generated"  # the rules on screen are tested before Save
    assert (await c.post(base() + "/variant-rules/test", json={**test, "lines_text": "X\n"}, headers=h)).status_code == 422


async def test_documents_listing_shows_uploads_with_revision_status(c, pool):
    from app.agent_builder.resources.ingest import IngestOptions, ingest_resource
    from app.agent_builder.store.resources_repo import ResourcesRepository

    await make_live(pool, definition_dict=agent_def())
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    csv = b"code,price\nA1,5\nB2,6\n"
    r1 = await ingest_resource(ResourcesRepository(pool, A), None, agent_id=aid, name="book", data=csv, filename="book.csv", options=IngestOptions(kind="table"))
    assert r1.ok
    bad = await ingest_resource(ResourcesRepository(pool, A), None, agent_id=aid, name="book", data=b"", filename="book2.csv", options=IngestOptions(kind="table"))
    assert not bad.ok
    docs = (await c.get(base() + "/documents", headers=hdr())).json()["documents"]
    assert docs[0]["name"] == "book" and docs[0]["live_revision"] == 1 and docs[0]["newest"]["state"] == "failed" and docs[0]["newest"]["file"] == "book2.csv"
    # an uploaded table can be edited: etag is the newest number (the failed upload counts), the rows come from the parsed one
    t = (await c.get(base() + "/tables/book", headers=hdr())).json()
    assert t["etag"] == "r2" and t["revision"] == 1 and [x["code"] for x in t["rows"]] == ["A1", "B2"] and t["columns"][1]["type"] == "money"
    ov = (await c.get(base() + "/overview", headers=hdr())).json()
    assert ov["tables"][0]["name"] == "book" and ov["tables"][0]["declared"] is False and ov["save"]["mode"] == "live"


# ------------------------------------------------------------------------------------------------------ contract fixtures
import json
import os
from pathlib import Path

from tests.agent_builder.test_p4_draft_pg import shape

FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "data"


def _pin(name, body):
    """The fixtures are real answers. Set WRITE_FIXTURES=1 to regenerate; otherwise the key paths and JSON types must equal the file."""
    f = FIX / name
    if os.environ.get("WRITE_FIXTURES") or not f.exists():
        FIX.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(body, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
    assert shape(body) == shape(json.loads(f.read_text())), name


async def test_contract_fixtures_equal_real_answers(c, pool):
    await make_live(pool, definition_dict=agent_def())
    h = hdr()
    created = await mk_table(c)
    _pin("table.create.response.json", created)
    _pin("table.get.json", (await c.get(base() + "/tables/prices", headers=h)).json())
    ops = {"etag": "r1", "note": "price change", "ops": [{"op": "update", "key": "A1", "values": {"Price CAD": "12.00"}}, {"op": "add", "values": {"Code": "B2", "Price CAD": 3}}]}
    _pin("rows.ops.request.json", ops)
    _pin("rows.ops.response.json", (await c.post(base() + "/tables/prices/rows", json=ops, headers=h)).json())
    _pin("table.history.json", (await c.get(base() + "/tables/prices/history", headers=h)).json())
    _pin("table.diff.json", (await c.get(base() + "/tables/prices/diff", headers=h)).json())
    paste = {"text": "Code\tPrice CAD\nA1\t$11\nC3\t7.25", "mode": "upsert"}
    _pin("paste.request.json", paste)
    _pin("paste.preview.json", (await c.post(base() + "/tables/prices/paste", json=paste, headers=h)).json())
    _pin("error.invalid.json", (await c.put(base() + "/tables/prices", json={"etag": "r2", "rows": [{"Code": "A", "Price CAD": "x"}]}, headers=h)).json())
    _pin("error.stale_etag.json", (await c.put(base() + "/tables/prices", json={"etag": "r1", "rows": []}, headers=h)).json())
    rules = (await c.post(base() + "/rules", json={"name": "rulebook", "rows": [{"id": "R1", "category": "Price", "when": "price differs", "then": "flag it", "severity": "review", "authority": "Contract"}]}, headers=h)).json()
    _pin("rules.create.response.json", rules)
    _pin("rules.get.json", (await c.get(base() + "/rules/rulebook", headers=h)).json())
    _pin("overview.get.json", (await c.get(base() + "/overview", headers=h)).json())
    _pin("templates.get.json", (await c.get(base() + "/templates", headers=h)).json())
    form = {"key": "V2-1", "variant": 2, "order": 1, "title": "Heavy duty", "rule_ids": ["RT-1"], "action": "replace", "applies_when": {"facts_true": ["heavy"]},
            "built_from": {"category": "part", "code_pattern": r"^(?P<size>\w+)$"}, "add_codes": ["{size}"], "add_category": "part", "remove_category": "part", "no_option_text": "No option."}
    _pin("variant.preview.request.json", {"form": form})
    pv = (await c.post(base() + "/variant-rules/preview", json={"form": form}, headers=h)).json()
    _pin("variant.preview.response.json", pv)
    assert (await c.post(base() + "/tables", json={"name": "variants", "template": "variant_rules", "rows": [pv["row"]]}, headers=h)).status_code == 200
    test = {"table": "variants", "price_table": "prices", "variant": 2, "lines_text": "A1\tpart\t2\t10", "facts": {"heavy": True}}
    _pin("variant.test.request.json", test)
    _pin("variant.test.response.json", (await c.post(base() + "/variant-rules/test", json=test, headers=h)).json())
