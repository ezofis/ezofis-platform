"""Ingestion against a real Postgres (pgvector image): revisions, supersede, failure
rollback, active uniqueness, pinning, cascade delete. Skipped without
AGENT_BUILDER_TEST_DATABASE_URL (see README.md)."""
import asyncpg
import pytest

from app.agent_builder.resources import FakeEmbedder, IngestOptions, RuleImportConfig, TableImportConfig, ingest_resource
from app.agent_builder.resources.embedder import RetryingEmbedder
from app.agent_builder.store import NotFoundError
from app.agent_builder.store.resources_repo import ResourcesRepository
from tests.agent_builder.resource_fixtures import PRICE_ROWS, RULE_SHEETS, make_docx, make_pdf, make_xlsx


@pytest.fixture
def rrepo(pool):
    return ResourcesRepository(pool, "tenant-a")


@pytest.fixture
async def agent(rrepo):
    return await rrepo.base.create_agent(name="Qualify Agent")


@pytest.fixture
def emb():
    return RetryingEmbedder(FakeEmbedder())


def _doc(text):
    return make_docx([("h1", "Limits"), ("p", text)])


async def _ingest(rrepo, emb, agent, name, data, filename, **opts):
    return await ingest_resource(rrepo, emb, agent_id=agent["id"], name=name, data=data, filename=filename, options=IngestOptions(**opts))


async def test_document_ingest_activates_and_records_embedding_info(rrepo, agent, emb, pool):
    r = await _ingest(rrepo, emb, agent, "manual", _doc("Clutch width limit is 48 inches."), "m.docx")
    assert r.ok and r.resource["status"] == "active" and r.resource["parsed_state"] == "parsed" and r.revision == 1
    assert (r.resource["embedding_model"], r.resource["embedding_dim"]) == ("fake-hash-embedding", 1536)
    c = await rrepo.counts(r.resource["id"])
    assert c["chunks"] >= 1 and c["chunks_embedded"] == c["chunks"]
    chunk = (await rrepo.base.list_chunks(r.resource["id"]))[0]
    assert chunk["section"] == "Limits" and "48 inches" in chunk["text"]
    # semantic sanity: the nearest chunk to the same text is that chunk
    q = "[" + ",".join(map(str, (await emb.embed([chunk["text"]]))[0])) + "]"
    hit = await pool.fetchval("SELECT id::text FROM agents.resource_chunk ORDER BY embedding <=> $1::vector LIMIT 1", q)
    assert hit == chunk["id"]


async def test_new_revision_supersedes_old_and_keeps_its_data(rrepo, agent, emb):
    r1 = await _ingest(rrepo, emb, agent, "manual", _doc("version one"), "m.docx")
    r2 = await _ingest(rrepo, emb, agent, "manual", _doc("version two"), "m.docx")
    assert (r1.revision, r2.revision) == (1, 2)
    revs = {r["revision"]: r["status"] for r in await rrepo.list_revisions(agent["id"], "manual")}
    assert revs == {1: "superseded", 2: "active"}
    assert (await rrepo.base.get_active_resource(agent["id"], "manual"))["id"] == r2.resource["id"]
    assert (await rrepo.counts(r1.resource["id"]))["chunks"] >= 1  # superseded data kept


async def test_failed_parse_keeps_old_active_and_marks_new_failed(rrepo, agent, emb):
    r1 = await _ingest(rrepo, emb, agent, "book", make_xlsx({"S": [["Rule ID", "Text"], ["R1", "a"]]}), "b.xlsx", kind="rulebook")
    bad = await _ingest(rrepo, emb, agent, "book", b"this is not a workbook", "b.xlsx", kind="rulebook")
    assert r1.ok and not bad.ok and "readable Excel" in bad.error
    f = bad.resource
    assert (f["revision"], f["status"], f["parsed_state"]) == (2, "pending", "failed") and "readable Excel" in f["parse_error"]
    assert (await rrepo.base.get_active_resource(agent["id"], "book"))["id"] == r1.resource["id"]
    assert (await rrepo.counts(f["id"])) == {"chunks": 0, "chunks_embedded": 0, "rulebook_rows": 0, "lookup_rows": 0}


async def test_scanned_only_pdf_fails_with_ocr_hint(rrepo, agent, emb):
    r = await _ingest(rrepo, emb, agent, "scan", make_pdf(["", ""]), "s.pdf")
    assert not r.ok and "OCR" in r.error and r.resource["parsed_state"] == "failed"


async def test_embedding_failure_keeps_old_active(rrepo, agent, emb):
    await _ingest(rrepo, emb, agent, "manual", _doc("good"), "m.docx")

    class Wrong:
        model, dim = "x", 1536

        async def embed(self, texts):
            return [[0.1] * 7 for _ in texts]

    r2 = await _ingest(rrepo, RetryingEmbedder(Wrong()), agent, "manual", _doc("second"), "m.docx")
    assert not r2.ok and "7 dimensions" in r2.error
    assert (await rrepo.base.get_active_resource(agent["id"], "manual"))["revision"] == 1


async def test_db_error_inside_the_transaction_rolls_everything_back(rrepo, agent, emb, pool):
    r1 = await _ingest(rrepo, emb, agent, "book", make_xlsx({"S": [["Rule ID", "Text"], ["R1", "a"]]}), "b.xlsx", kind="rulebook")
    pend = await rrepo.create_pending(agent["id"], name="book", kind="rulebook")
    with pytest.raises(asyncpg.CheckViolationError):  # severity outside block/review/info
        await rrepo.activate_ingested(pend["id"], chunks=[{"text": "x", "embedding": [0.0] * 1536}],
                                      rulebook_rows=[{"rule_key": "A", "severity": "BOGUS"}], embedding_model="m", embedding_dim=1536)
    assert (await rrepo.counts(pend["id"]))["chunks"] == 0  # chunk insert rolled back too
    assert (await rrepo.base.get_active_resource(agent["id"], "book"))["id"] == r1.resource["id"]
    assert (await rrepo.base.get_resource(pend["id"]))["status"] == "pending"
    rb = await rrepo.base.get_active_rulebook(agent["id"], "book")
    assert rb["resource_id"] == r1.resource["id"]


async def test_only_one_active_revision_is_enforced_by_the_database(rrepo, agent, emb, pool):
    r1 = await _ingest(rrepo, emb, agent, "m", _doc("one"), "m.docx")
    r2 = await _ingest(rrepo, emb, agent, "m", _doc("two"), "m.docx")
    with pytest.raises(asyncpg.UniqueViolationError):
        await pool.execute("UPDATE agents.resource SET status = 'active' WHERE id = $1::uuid", r1.resource["id"])
    assert r2.resource["status"] == "active"


async def test_activate_requires_a_pending_revision(rrepo, agent, emb):
    r = await _ingest(rrepo, emb, agent, "m", _doc("one"), "m.docx")
    with pytest.raises(ValueError, match="pending"):
        await rrepo.activate_ingested(r.resource["id"], chunks=[])


async def test_rulebook_ingest_exact_get_rule_and_report(rrepo, agent, emb):
    cfg = RuleImportConfig(key_columns_by_table={"Required Inputs": ["Family", "Field"]})
    r = await _ingest(rrepo, emb, agent, "rules", make_xlsx(RULE_SHEETS), "r.xlsx", kind="rulebook", rules=cfg)
    assert r.ok
    rb = await rrepo.base.get_active_rulebook(agent["id"], "rules")
    assert rb["resource_id"] == r.resource["id"] and rb["revision"] == 1
    rule = await rrepo.base.get_rule(rb["id"], "RT-1")
    assert rule["severity"] == "block" and rule["then_text"] == "Stop" and rule["category"] == "Review Triggers"
    assert (await rrepo.base.get_rule(rb["id"], "Clutch / Width"))["extra"]["Mandatory"] == "Yes"
    counts = await rrepo.counts(r.resource["id"])
    assert counts["rulebook_rows"] == 7 and counts["chunks"] >= 2
    codes = {w["code"] for w in r.report["warnings"]}
    assert {"duplicate_rule_id", "missing_rule_id"} <= codes
    assert r.report["rules"]["rows_kept"] == 7
    # second revision supersedes rulebook too
    r2 = await _ingest(rrepo, emb, agent, "rules", make_xlsx({"S": [["Rule ID", "Condition"], ["N1", "new"]]}), "r.xlsx", kind="rulebook")
    rb2 = await rrepo.base.get_active_rulebook(agent["id"], "rules")
    assert rb2["resource_id"] == r2.resource["id"] and rb2["revision"] == 2
    assert await rrepo.base.get_rule(rb2["id"], "RT-1") is None and await rrepo.base.get_rule(rb["id"], "RT-1") is not None


async def test_rulebook_without_any_rule_id_column_fails_readably(rrepo, agent, emb):
    r = await _ingest(rrepo, emb, agent, "rules", make_xlsx({"S": [["A", "B"], ["1", "2"]]}), "r.xlsx", kind="rulebook")
    assert not r.ok and "No rules found" in r.error


async def test_table_ingest_exact_lookup_aliases_and_chunks(rrepo, agent, emb):
    cfg = TableImportConfig(key_columns=["Product Code"], alias_columns=["Old Code"])
    r = await _ingest(rrepo, emb, agent, "pb", make_xlsx({"Prices": PRICE_ROWS}), "p.xlsx", kind="table", table=cfg)
    assert r.ok and r.report["table"]["rows_kept"] == 5 and r.report["table"]["alias_rows"] == 3
    hit = await rrepo.base.lookup(agent["id"], "pb", "wt-200")
    assert hit["revision"] == 1 and hit["row"]["Price CAD"] == 99
    old = await rrepo.base.lookup(agent["id"], "pb", "OLD-100B")
    assert old["row"]["_alias_of"] == "WT-100" and old["row"]["Price CAD"] == 1234.5
    assert (await rrepo.base.lookup(agent["id"], "pb", "WT-100"))["row"]["Description"] == "Operator"  # canonical, first wins
    c = await rrepo.counts(r.resource["id"])
    assert c["lookup_rows"] == 8 and c["chunks"] >= 1


async def test_pin_older_revision_switches_derived_data_too(rrepo, agent, emb):
    cfg = TableImportConfig(key_columns=["Code"])
    await _ingest(rrepo, emb, agent, "pb", make_xlsx({"P": [["Code", "Price"], ["A", "1"]]}), "p.xlsx", kind="table", table=cfg)
    await _ingest(rrepo, emb, agent, "pb", make_xlsx({"P": [["Code", "Price"], ["A", "2"]]}), "p.xlsx", kind="table", table=cfg)
    assert (await rrepo.base.lookup(agent["id"], "pb", "A"))["row"]["Price"] == 2
    pinned = await rrepo.pin_revision(agent["id"], "pb", 1)
    assert pinned["status"] == "active" and pinned["revision"] == 1
    hit = await rrepo.base.lookup(agent["id"], "pb", "A")
    assert (hit["revision"], hit["row"]["Price"]) == (1, 1)
    assert {r["revision"]: r["status"] for r in await rrepo.list_revisions(agent["id"], "pb")} == {1: "active", 2: "superseded"}
    with pytest.raises(NotFoundError):
        await rrepo.pin_revision(agent["id"], "pb", 9)


async def test_cannot_pin_a_failed_revision(rrepo, agent, emb):
    await _ingest(rrepo, emb, agent, "m", _doc("ok"), "m.docx")
    bad = await _ingest(rrepo, emb, agent, "m", b"", "m.docx")
    assert not bad.ok
    with pytest.raises(ValueError, match="not parsed"):
        await rrepo.pin_revision(agent["id"], "m", bad.revision)


async def test_delete_cascades_chunks_rows_and_lookup_tables(rrepo, agent, emb, pool):
    cfg = TableImportConfig(key_columns=["Code"])
    r = await _ingest(rrepo, emb, agent, "pb", make_xlsx({"P": [["Code", "Price"], ["A", "1"]]}), "p.xlsx", kind="table", table=cfg)
    rb = await _ingest(rrepo, emb, agent, "rules", make_xlsx({"S": [["Rule ID", "Condition"], ["N1", "x"]]}), "r.xlsx", kind="rulebook")
    await rrepo.delete_resource(r.resource["id"])
    assert await pool.fetchval("SELECT count(*) FROM agents.lookup_table") == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.lookup_row") == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE resource_id = $1::uuid", r.resource["id"]) == 0
    assert await rrepo.delete_resource_by_name(agent["id"], "rules") == 1
    assert await pool.fetchval("SELECT count(*) FROM agents.rulebook_row") == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.rulebook") == 0
    with pytest.raises(NotFoundError):
        await rrepo.base.get_resource(rb.resource["id"])


async def test_tenant_isolation(pool, rrepo, agent, emb):
    other = ResourcesRepository(pool, "tenant-b")
    with pytest.raises(NotFoundError):
        await ingest_resource(other, emb, agent_id=agent["id"], name="x", data=b"hi", filename="a.txt")
    r = await _ingest(rrepo, emb, agent, "m", _doc("one"), "m.docx")
    with pytest.raises(NotFoundError):
        await other.delete_resource(r.resource["id"])
    with pytest.raises(NotFoundError):
        await other.pin_revision(agent["id"], "m", 1)


async def test_no_embedder_gives_text_search_only(rrepo, agent, pool):
    r = await ingest_resource(rrepo, None, agent_id=agent["id"], name="t", data=b"# Head\nalpha beta gamma", filename="t.md")
    assert r.ok and r.resource["embedding_model"] is None
    c = await rrepo.counts(r.resource["id"])
    assert c["chunks"] == 1 and c["chunks_embedded"] == 0
    assert await pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE text_search @@ to_tsquery('english','alpha')") == 1


async def test_rule_book_precedence_follows_definition_order_on_real_data(rrepo, agent, emb):
    import json as _json

    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.tools import ToolContext, registry_for
    from tests.agent_builder.runner_support import definition

    main = make_xlsx({"Rules": [["rule_id", "Condition", "Agent Action", "Severity"], ["R-1", "alpha base", "base action", "Review"], ["R-2", "alpha main only", "main only", "Info"]]})
    ovr = make_xlsx({"Rules": [["rule_id", "Condition", "Agent Action", "Severity"], ["R-1", "alpha written override", "override action", "Block"], ["R-9", "alpha new", "new", "Info"]]})
    await _ingest(rrepo, emb, agent, "main-book", main, "m.xlsx", kind="rulebook")
    await _ingest(rrepo, emb, agent, "written-overrides", ovr, "o.xlsx", kind="rulebook")
    repo = rrepo.base
    books = {n: await repo.get_active_rulebook(agent["id"], n) for n in ("written-overrides", "main-book")}  # definition order
    d = definition_from_dict(definition(tools=["submit_output", "get_rule", "search_rules"]))
    ctx = ToolContext(repo=repo, agent_id=agent["id"], definition=d, output_schema=d.output.json_schema, rulebooks=books)
    reg = registry_for(["get_rule", "search_rules"])
    got = (await reg.execute("get_rule", _json.dumps({"rule_key": "R-1"}), ctx)).content
    assert (got["then"], got["severity"], got["source"], got["overrides"]) == ("override action", "block", "written-overrides r1", ["main-book r1"])
    assert (await reg.execute("get_rule", _json.dumps({"rule_key": "R-2"}), ctx)).content["source"] == "main-book r1"
    res = (await reg.execute("search_rules", _json.dumps({"query": "alpha", "top_k": 10}), ctx)).content
    assert sorted(r["rule_key"] for r in res["rules"]) == ["R-1", "R-2", "R-9"]
    # reversed definition order: the main book wins
    ctx.rulebooks = {n: books[n] for n in ("main-book", "written-overrides")}
    assert (await reg.execute("get_rule", _json.dumps({"rule_key": "R-1"}), ctx)).content["then"] == "base action"


async def test_column_aliases_and_test_id_through_the_pipeline(rrepo, agent, emb):
    cfg = TableImportConfig(key_columns=["Product Code"], column_aliases={"Price CAD": "price"})
    await _ingest(rrepo, emb, agent, "pb", make_xlsx({"P": [["Product Code", "Price CAD"], ["A-1", "$12.34"]]}), "p.xlsx", kind="table", table=cfg)
    row = (await rrepo.base.lookup(agent["id"], "pb", "a-1"))["row"]
    assert row["Price CAD"] == row["price_cad"] == row["price"] == 12.34 and row["price_cents"] == row["price_cad_cents"] == 1234
    r = await _ingest(rrepo, emb, agent, "train", make_xlsx({"Training Examples": [["Test ID", "Scenario"], ["T-1", "s"]]}), "t.xlsx", kind="rulebook")
    assert r.ok and (await rrepo.base.get_rule((await rrepo.base.get_active_rulebook(agent["id"], "train"))["id"], "T-1"))["when_text"] == "s"
