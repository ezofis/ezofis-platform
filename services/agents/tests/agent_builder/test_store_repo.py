"""Repository behaviour against a real Postgres."""
import asyncpg
import pytest

from app.agent_builder.definition import DefinitionError, dump_definition, load_example
from app.agent_builder.store import AgentBuilderRepository, ImmutableVersionError, NotFoundError

TOY = "toy-summarizer"


def _toy(text_suffix=""):
    d = load_example(TOY)
    return d.model_copy(update={"instructions": d.instructions + text_suffix})


# ------------------------------------------------------------------ agents
async def test_agent_crud_and_slug(repo):
    a = await repo.create_agent(name="Qualify Agent", description="d", kind="decide", created_by="u1")
    assert a["slug"] == "qualify-agent" and a["status"] == "draft" and a["tenant_id"] == "tenant-a"
    assert (await repo.find_agent_by_slug("qualify-agent"))["id"] == a["id"]
    b = await repo.update_agent(a["id"], description="new", updated_by="u2")
    assert b["description"] == "new" and b["updated_by"] == "u2"
    assert [x["id"] for x in await repo.list_agents()] == [a["id"]]
    with pytest.raises(ValueError):
        await repo.update_agent(a["id"], tenant_id="x")
    with pytest.raises(asyncpg.UniqueViolationError):
        await repo.create_agent(name="Other", slug="qualify-agent")


async def test_tenant_scoping(repo, other_repo):
    a = await repo.create_agent(name="Mine")
    with pytest.raises(NotFoundError):
        await other_repo.get_agent(a["id"])
    assert await other_repo.list_agents() == []
    assert await other_repo.find_agent_by_slug("mine") is None
    # same slug is allowed in another tenant
    assert (await other_repo.create_agent(name="Mine"))["tenant_id"] == "tenant-b"
    v = await repo.save_draft(a["id"], _toy())
    with pytest.raises(NotFoundError):
        await other_repo.get_version(v["id"])
    with pytest.raises(NotFoundError):
        await other_repo.publish_version(v["id"])
    r = await repo.create_resource(a["id"], name="pb")
    with pytest.raises(NotFoundError):
        await other_repo.get_resource(r["id"])


# ---------------------------------------------------------------- versions
async def test_draft_overwrite_then_publish(repo):
    a = await repo.create_agent(name="A")
    v1 = await repo.save_draft(a["id"], _toy())
    assert v1["number"] == 1 and v1["state"] == "draft" and v1["definition"]["version"] == 1
    v1b = await repo.save_draft(a["id"], _toy(" Extra."), note="edit")
    assert v1b["id"] == v1["id"] and v1b["content_hash"] != v1["content_hash"] and v1b["note"] == "edit"
    pub = await repo.publish_version(v1["id"])
    assert pub["state"] == "published" and pub["published_at"] is not None
    agent = await repo.get_agent(a["id"])
    assert agent["current_version_id"] == v1["id"] and agent["status"] == "active"
    v2 = await repo.save_draft(a["id"], _toy(" v2"))
    assert v2["number"] == 2 and v2["id"] != v1["id"]
    assert [v["number"] for v in await repo.list_versions(a["id"])] == [2, 1]
    assert (await repo.get_version_by_number(a["id"], 1))["state"] == "published"


async def test_content_hash_stable_across_version_numbers(repo):
    a = await repo.create_agent(name="A")
    b = await repo.create_agent(name="B")
    va = await repo.save_draft(a["id"], _toy())
    vb = await repo.save_draft(b["id"], _toy())
    await repo.publish_version(va["id"])
    v2 = await repo.save_draft(a["id"], _toy())
    assert va["content_hash"] == vb["content_hash"] == v2["content_hash"]


async def test_retire(repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    with pytest.raises(ImmutableVersionError):
        await repo.retire_version(v["id"])  # draft
    await repo.publish_version(v["id"])
    r = await repo.retire_version(v["id"])
    assert r["state"] == "retired" and r["retired_at"] is not None
    assert (await repo.get_agent(a["id"]))["current_version_id"] is None


async def test_invalid_definition_rejected_before_db(repo):
    a = await repo.create_agent(name="A")
    with pytest.raises(DefinitionError):
        await repo.save_draft(a["id"], {"agent": "x"})
    assert await repo.list_versions(a["id"]) == []


# ------------------------------------------------------------- immutability
async def test_published_version_cannot_be_modified_by_repo(repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    await repo.publish_version(v["id"])
    with pytest.raises(ImmutableVersionError):
        await repo.publish_version(v["id"])
    with pytest.raises(ImmutableVersionError):
        await repo.delete_draft(v["id"])
    # saving again creates a NEW draft, never touches the published row
    v2 = await repo.save_draft(a["id"], _toy(" changed"))
    assert v2["number"] == 2
    assert (await repo.get_version(v["id"]))["definition"] == v["definition"]


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE agents.agent_version SET definition = '{}'::jsonb WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET content_hash = 'x' WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET number = 99 WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET note = 'sneaky' WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET meta = '{\"x\": 1}'::jsonb WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET state = 'draft' WHERE id = $1::uuid",
        "UPDATE agents.agent_version SET published_at = now() WHERE id = $1::uuid",
        "DELETE FROM agents.agent_version WHERE id = $1::uuid",
    ],
)
async def test_db_guard_blocks_raw_sql_on_published(pool, repo, sql):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    await repo.publish_version(v["id"])
    with pytest.raises(asyncpg.RestrictViolationError):
        await pool.execute(sql, v["id"])
    assert (await repo.get_version(v["id"]))["state"] == "published"


async def test_db_guard_retired_is_frozen_and_agent_delete_blocked(pool, repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    await repo.publish_version(v["id"])
    await repo.retire_version(v["id"])
    with pytest.raises(asyncpg.RestrictViolationError):
        await pool.execute("UPDATE agents.agent_version SET state = 'published' WHERE id = $1::uuid", v["id"])
    with pytest.raises(asyncpg.RestrictViolationError):
        await pool.execute("DELETE FROM agents.agent WHERE id = $1::uuid", a["id"])  # cascade hits the version


async def test_draft_is_still_editable_and_deletable(pool, repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    await pool.execute("UPDATE agents.agent_version SET note = 'ok' WHERE id = $1::uuid", v["id"])
    await repo.delete_draft(v["id"])
    assert await repo.list_versions(a["id"]) == []


async def test_only_one_draft_per_agent(pool, repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    with pytest.raises(asyncpg.UniqueViolationError):
        await pool.execute(
            "INSERT INTO agents.agent_version (agent_id, number, state, definition, content_hash) "
            "VALUES ($1::uuid, 2, 'draft', '{}'::jsonb, 'h')", a["id"],
        )


# ------------------------------------------------------- import / export
async def test_import_export_round_trip_lossless(repo):
    for name in ("toy-summarizer", "qualify-skeleton"):
        d = load_example(name)
        v = await repo.import_definition(dump_definition(d, "yaml"), fmt="yaml", created_by="u")
        assert v["definition"]["version"] == v["number"]
        exported = await repo.export_definition(v["id"], "yaml")
        from app.agent_builder.definition import load_definition

        back = load_definition(exported, "yaml")
        assert back.model_copy(update={"version": None}) == d.model_copy(update={"version": None})
        assert back.version == v["number"]
        # YAML -> DB -> YAML -> DB: identical content hash
        v2 = await repo.import_definition(exported, fmt="yaml")
        assert v2["content_hash"] == v["content_hash"]


async def test_import_json_and_publish(repo):
    d = load_example(TOY)
    v = await repo.import_definition(dump_definition(d, "json"), fmt="json", publish=True)
    assert v["state"] == "published"
    agent = await repo.find_agent_by_slug("toy-summarizer")
    assert agent["name"] == "Toy summarizer" and agent["kind"] == "generate" and agent["status"] == "active"


async def test_import_invalid_gives_readable_error(repo):
    with pytest.raises(DefinitionError) as e:
        await repo.import_definition("agent: Bad Slug\ninstructions: x\n")
    assert "agent" in str(e.value)
    assert await repo.list_agents() == []


# --------------------------------------------------------------- resources
async def test_resource_revisions_latest_active_wins(repo):
    a = await repo.create_agent(name="A")
    r1 = await repo.create_resource(a["id"], name="price-book", kind="catalog", content_hash="h1")
    assert r1["revision"] == 1 and r1["status"] == "pending"
    assert await repo.get_active_resource(a["id"], "price-book") is None
    with pytest.raises(ValueError):
        await repo.activate_resource(r1["id"])  # not parsed yet
    await repo.set_resource_parsed(r1["id"], ok=True)
    await repo.activate_resource(r1["id"])
    r2 = await repo.create_resource(a["id"], name="price-book", kind="catalog", content_hash="h2")
    assert r2["revision"] == 2
    assert (await repo.get_active_resource(a["id"], "price-book"))["id"] == r1["id"]  # old stays until parsed
    await repo.set_resource_parsed(r2["id"], ok=True)
    await repo.activate_resource(r2["id"])
    assert (await repo.get_active_resource(a["id"], "price-book"))["id"] == r2["id"]
    revs = {r["revision"]: r["status"] for r in await repo.list_resources(a["id"], include_superseded=True)}
    assert revs == {1: "superseded", 2: "active"}
    failed = await repo.create_resource(a["id"], name="price-book")
    await repo.set_resource_parsed(failed["id"], ok=False, error="bad file")
    assert (await repo.get_resource(failed["id"]))["parsed_state"] == "failed"
    assert (await repo.get_active_resource(a["id"], "price-book"))["id"] == r2["id"]


async def test_chunks_with_and_without_embedding(pool, repo):
    a = await repo.create_agent(name="A")
    r = await repo.create_resource(a["id"], name="doc")
    n = await repo.add_chunks(r["id"], [{"text": "alpha beta", "page": 1, "meta": {"k": 1}}, {"text": "gamma", "section": "S"}])
    assert n == 2
    await repo.add_chunks(r["id"], [{"text": "delta"}])
    chunks = await repo.list_chunks(r["id"])
    assert [c["seq"] for c in chunks] == [0, 1, 2] and chunks[0]["meta"] == {"k": 1} and chunks[1]["section"] == "S"
    hit = await pool.fetchval("SELECT count(*) FROM agents.resource_chunk WHERE text_search @@ to_tsquery('english','alpha')")
    assert hit == 1


async def test_chunk_embedding_pgvector(pool, repo):
    has = await pool.fetchval("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector')")
    if not has:
        pytest.skip("pgvector not installed in the test database")
    a = await repo.create_agent(name="A")
    r = await repo.create_resource(a["id"], name="doc")
    vec = [0.0] * 1536
    vec[0] = 1.0
    await repo.add_chunks(r["id"], [{"text": "x", "embedding": vec}])
    d = await pool.fetchval("SELECT embedding <=> $1::vector FROM agents.resource_chunk", "[" + ",".join(map(str, vec)) + "]")
    assert d == pytest.approx(0.0)


# --------------------------------------------------------------- rule books
async def test_rulebook_revisions_and_rows(repo):
    a = await repo.create_agent(name="A")
    rows = [
        {"rule_key": "COMM-004", "category": "comm", "when_text": "w", "then_text": "t", "severity": "block", "extra": {"col": 1}},
        {"rule_key": "COMM-005", "severity": "review"},
    ]
    rb1 = await repo.create_rulebook(a["id"], name="qual", rows=rows, columns=["id", "when"])
    assert rb1["revision"] == 1 and rb1["columns"] == ["id", "when"]
    got = await repo.list_rulebook_rows(rb1["id"])
    assert [r["rule_key"] for r in got] == ["COMM-004", "COMM-005"] and got[0]["extra"] == {"col": 1}
    assert (await repo.get_rule(rb1["id"], "COMM-005"))["severity"] == "review"
    assert await repo.get_rule(rb1["id"], "NOPE") is None
    rb2 = await repo.create_rulebook(a["id"], name="qual", rows=rows[:1])
    assert rb2["revision"] == 2
    assert (await repo.get_active_rulebook(a["id"], "qual"))["id"] == rb2["id"]
    assert len(await repo.list_rulebook_rows(rb1["id"])) == 2  # old revision kept


async def test_rulebook_rejects_duplicate_keys_atomically(repo):
    a = await repo.create_agent(name="A")
    with pytest.raises(asyncpg.UniqueViolationError):
        await repo.create_rulebook(a["id"], name="qual", rows=[{"rule_key": "X"}, {"rule_key": "X"}])
    assert await repo.get_active_rulebook(a["id"], "qual") is None


async def test_rulebook_bad_severity(repo):
    a = await repo.create_agent(name="A")
    with pytest.raises(asyncpg.CheckViolationError):
        await repo.create_rulebook(a["id"], name="q", rows=[{"rule_key": "X", "severity": "loud"}])


# ------------------------------------------------------------------ lookups
async def test_lookup_exact_with_revision(repo):
    a = await repo.create_agent(name="A")
    await repo.create_lookup_table(
        a["id"], name="price", key_columns=["sku"],
        rows=[{"sku": "ab-1", "price": "10.50"}, {"sku": "CD-2", "price": "7"}],
    )
    hit = await repo.lookup(a["id"], "price", " AB-1 ")
    assert hit == {"revision": 1, "row": {"sku": "ab-1", "price": "10.50"}}
    assert await repo.lookup(a["id"], "price", "zz") is None
    await repo.create_lookup_table(a["id"], name="price", key_columns=["sku"], rows=[{"sku": "ab-1", "price": "11"}])
    assert (await repo.lookup(a["id"], "price", "ab-1"))["revision"] == 2
    assert await repo.lookup(a["id"], "price", "CD-2") is None  # latest revision only


async def test_lookup_composite_key_and_validation(repo, other_repo):
    a = await repo.create_agent(name="A")
    await repo.create_lookup_table(a["id"], name="t", key_columns=["a", "b"], rows=[{"a": 1, "b": "x", "v": 9}])
    assert (await repo.lookup(a["id"], "t", [1, "X"]))["row"]["v"] == 9
    assert await repo.lookup(a["id"], "t", [1, "y"]) is None
    assert await other_repo.lookup(a["id"], "t", [1, "x"]) is None  # other tenant
    with pytest.raises(ValueError):
        await repo.create_lookup_table(a["id"], name="bad", key_columns=["a"], rows=[{"b": 1}])
    assert await repo.lookup(a["id"], "bad", "1") is None  # failed create rolled back
    with pytest.raises(ValueError):
        await repo.create_lookup_table(a["id"], name="bad", key_columns=[], rows=[])


# --------------------------------------------------------------- runs/steps
async def test_run_lifecycle_and_trace(repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    run, created = await repo.create_run(v["id"], instance_id="i1", activity_id="a1", correlation_id="c1", input_refs={"f": ["x"]})
    assert created and run["status"] == "running" and run["input_refs"] == {"f": ["x"]}
    s1 = await repo.add_run_step(run["id"], kind="model_call", request={"m": 1}, tokens_in=10, tokens_out=5, ms=100)
    s2 = await repo.add_run_step(run["id"], kind="tool_call", request={"t": "lookup"}, response={"r": 1})
    assert (s1["seq"], s2["seq"]) == (1, 2)
    fin = await repo.finish_run(run["id"], status="succeeded", outcome="QUALIFY", output={"decision": "qualify"}, tokens_in=10, tokens_out=5, latency_ms=120, resource_revisions={"price-book": 2})
    assert fin["status"] == "succeeded" and fin["output"] == {"decision": "qualify"} and fin["finished_at"]
    assert fin["resource_revisions"] == {"price-book": 2}
    steps = await repo.list_run_steps(run["id"])
    assert [s["kind"] for s in steps] == ["model_call", "tool_call"] and steps[1]["response"] == {"r": 1}
    with pytest.raises(asyncpg.CheckViolationError):
        await repo.add_run_step(run["id"], kind="bogus")


async def test_run_idempotency(repo, other_repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    r1, c1 = await repo.create_run(v["id"], idempotency_key="inst1:act1:1")
    r2, c2 = await repo.create_run(v["id"], idempotency_key="inst1:act1:1")
    assert c1 and not c2 and r1["id"] == r2["id"]
    r3, c3 = await repo.create_run(v["id"], idempotency_key="inst1:act1:2")
    assert c3 and r3["id"] != r1["id"]
    with pytest.raises(NotFoundError):
        await other_repo.get_run(r1["id"])
    with pytest.raises(NotFoundError):
        await other_repo.finish_run(r1["id"], status="failed")


async def test_runs_pin_their_version_row(pool, repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    await repo.publish_version(v["id"])
    await repo.create_run(v["id"])
    with pytest.raises(asyncpg.RestrictViolationError):
        await pool.execute("DELETE FROM agents.agent_version WHERE id = $1::uuid", v["id"])


# ------------------------------------------------------------ tests/evals
async def test_test_sets_and_eval(repo, other_repo):
    a = await repo.create_agent(name="A")
    v = await repo.save_draft(a["id"], _toy())
    ts = await repo.create_test_set(a["id"], name="bench")
    c1 = await repo.add_test_case(ts["id"], name="case1", inputs={"files": ["a.pdf"]}, expected_accepted={"decision": "qualify"}, tags=["easy"], split="holdout")
    await repo.add_test_case(ts["id"], name="case2", expected_raw={"x": 1})
    assert c1["tags"] == ["easy"] and c1["inputs"] == {"files": ["a.pdf"]} and c1["expected_raw"] is None
    assert [c["name"] for c in await repo.list_test_cases(ts["id"])] == ["case1", "case2"]
    assert [c["name"] for c in await repo.list_test_cases(ts["id"], split="holdout")] == ["case1"]
    with pytest.raises(NotFoundError):
        await other_repo.add_test_case(ts["id"], name="x")
    er = await repo.create_eval_run(v["id"], ts["id"], repeat_n=3)
    run, _ = await repo.create_run(v["id"])
    res = await repo.add_eval_result(er["id"], case_id=c1["id"], run_id=run["id"], scores={"exact": 1.0}, passed=True, diff={})
    assert res["scores"] == {"exact": 1.0} and res["passed"] is True
    done = await repo.finish_eval_run(er["id"], summary={"pass_rate": 1.0})
    assert done["status"] == "completed" and done["summary"] == {"pass_rate": 1.0}
    assert len(await repo.list_eval_results(er["id"])) == 1
    assert await other_repo.list_eval_results(er["id"]) == []
    with pytest.raises(NotFoundError):
        await other_repo.add_eval_result(er["id"], case_id=c1["id"])


# ------------------------------------------------------------ number series
async def test_number_series_stub(repo, other_repo):
    s = await repo.create_number_series(name="quotes", format="EST-{seq:06}", start_value=261200, reset="yearly")
    assert s["next_value"] == 261200 and s["reset"] == "yearly"
    assert (await repo.get_number_series("quotes"))["id"] == s["id"]
    assert await other_repo.get_number_series("quotes") is None


def test_repo_requires_tenant(pool):
    with pytest.raises(ValueError):
        AgentBuilderRepository(pool, "  ")


# ------------------------------------------- one active revision per (agent, name)
async def test_db_enforces_one_active_resource_per_agent_and_name(pool, repo):
    a = await repo.create_agent(name="A")
    other = await repo.create_agent(name="B")
    ins = (
        "INSERT INTO agents.resource (tenant_id, agent_id, name, revision, status) "
        "VALUES ('tenant-a', $1::uuid, $2, $3, $4)"
    )
    await pool.execute(ins, a["id"], "price-book", 1, "active")
    with pytest.raises(asyncpg.UniqueViolationError):
        await pool.execute(ins, a["id"], "price-book", 2, "active")
    await pool.execute(ins, a["id"], "price-book", 2, "superseded")   # many superseded: fine
    await pool.execute(ins, a["id"], "price-book", 3, "pending")      # many pending: fine
    await pool.execute(ins, a["id"], "other-name", 1, "active")       # other name: fine
    await pool.execute(ins, other["id"], "price-book", 1, "active")   # other agent: fine


async def test_concurrent_activation_leaves_exactly_one_active(pool, repo):
    import asyncio

    a = await repo.create_agent(name="A")
    ids = []
    for _ in range(4):
        r = await repo.create_resource(a["id"], name="rb")
        await repo.set_resource_parsed(r["id"], ok=True)
        ids.append(r["id"])
    await asyncio.gather(*(repo.activate_resource(i) for i in ids))
    assert await pool.fetchval("SELECT count(*) FROM agents.resource WHERE agent_id=$1::uuid AND status='active'", a["id"]) == 1


async def test_resource_embedding_metadata_and_dim_check(pool, repo):
    a = await repo.create_agent(name="A")
    r = await repo.create_resource(a["id"], name="doc", embedding_model="text-embedding-3-small", embedding_dim=1536)
    assert r["embedding_model"] == "text-embedding-3-small" and r["embedding_dim"] == 1536
    with pytest.raises(ValueError):
        await repo.add_chunks(r["id"], [{"text": "x", "embedding": [0.1, 0.2]}])
