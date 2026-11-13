"""Migration: idempotent, creates every table, optional pgvector column."""
import pytest

from app.agent_builder.store import ensure_schema

EXPECTED = {
    "agent", "agent_version", "run", "run_step", "resource", "resource_chunk", "rulebook", "rulebook_row",
    "lookup_table", "lookup_row", "test_set", "test_case", "eval_run", "eval_result", "number_series",
}


async def test_creates_all_tables(pool):
    rows = await pool.fetch("SELECT table_name FROM information_schema.tables WHERE table_schema = 'agents'")
    assert EXPECTED <= {r["table_name"] for r in rows}


async def test_idempotent_and_concurrent(pool):
    import asyncio

    await ensure_schema(pool)
    await ensure_schema(pool)
    await asyncio.gather(*(ensure_schema(pool) for _ in range(3)))


async def test_existing_data_survives_rerun(pool, repo):
    a = await repo.create_agent(name="Keep me")
    await ensure_schema(pool)
    assert (await repo.get_agent(a["id"]))["name"] == "Keep me"


async def test_embedding_column_when_pgvector(pool):
    has_ext = await pool.fetchval("SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector')")
    has_col = await pool.fetchval(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='agents' "
        "AND table_name='resource_chunk' AND column_name='embedding')"
    )
    assert has_ext == has_col


async def test_does_not_touch_public_schema(pool):
    n = await pool.fetchval("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('agent','run','resource')")
    assert n == 0


# ------------------------------------------------- versioned migration runner
async def test_schema_migrations_recorded(pool):
    from app.agent_builder.store.schema import load_migrations

    rows = await pool.fetch("SELECT version, checksum FROM agents.schema_migrations ORDER BY version")
    files = load_migrations()
    assert [r["version"] for r in rows] == [m.version for m in files]
    assert [r["checksum"] for r in rows] == [m.checksum for m in files]
    assert files[0].version == "0001_core"


async def test_second_ensure_applies_nothing_and_fast_path(pool):
    from app.agent_builder.store import TenantAgentsSchema

    s = TenantAgentsSchema()
    assert await s.ensure(pool) == []
    # fast path: an already-ensured pool is never touched again
    class Boom:
        def acquire(self):
            raise AssertionError("fast path must not touch the pool")

    boom = Boom()
    s2 = TenantAgentsSchema()
    s2._ensured[id(boom)] = boom
    assert await s2.ensure(boom) == []
    assert await s.ensure(pool) == []  # real pool: recorded after the first call


async def test_missing_file_is_applied_in_order_and_recorded(pool, tmp_path):
    import shutil

    from app.agent_builder.store import TenantAgentsSchema
    from app.agent_builder.store.schema import MIGRATIONS_DIR

    d = tmp_path / "agents"
    shutil.copytree(MIGRATIONS_DIR, d)
    (d / "0900_extra.sql").write_text("CREATE TABLE IF NOT EXISTS agents.extra_probe (id int);\n")
    s = TenantAgentsSchema(d)
    assert await s.ensure(pool) == ["0900_extra"]
    assert await pool.fetchval("SELECT to_regclass('agents.extra_probe') IS NOT NULL")
    assert await TenantAgentsSchema(d).ensure(pool) == []


async def test_failed_file_rolls_back_and_is_not_recorded(pool, tmp_path):
    import shutil

    from app.agent_builder.store import TenantAgentsSchema
    from app.agent_builder.store.schema import MIGRATIONS_DIR

    d = tmp_path / "agents"
    shutil.copytree(MIGRATIONS_DIR, d)
    (d / "0002_bad.sql").write_text("CREATE TABLE agents.half_done (id int);\nSELECT 1/0;\n")
    with pytest.raises(Exception):
        await TenantAgentsSchema(d).ensure(pool)
    assert not await pool.fetchval("SELECT to_regclass('agents.half_done') IS NOT NULL")
    assert not await pool.fetchval("SELECT EXISTS (SELECT 1 FROM agents.schema_migrations WHERE version='0002_bad')")


async def test_edited_applied_file_fails_loudly(pool, tmp_path):
    import shutil

    from app.agent_builder.store import SchemaChecksumError, TenantAgentsSchema
    from app.agent_builder.store.schema import MIGRATIONS_DIR

    d = tmp_path / "agents"
    shutil.copytree(MIGRATIONS_DIR, d)
    f = d / "0001_core.sql"
    f.write_text(f.read_text() + "\n-- sneaky edit\n")
    with pytest.raises(SchemaChecksumError):
        await TenantAgentsSchema(d).ensure(pool)


async def test_checksum_ignores_line_endings(pool, tmp_path):
    import shutil

    from app.agent_builder.store import TenantAgentsSchema
    from app.agent_builder.store.schema import MIGRATIONS_DIR

    d = tmp_path / "agents"
    shutil.copytree(MIGRATIONS_DIR, d)
    f = d / "0001_core.sql"
    f.write_bytes(f.read_bytes().replace(b"\n", b"\r\n"))
    assert await TenantAgentsSchema(d).ensure(pool) == []


async def test_concurrent_ensure_from_separate_processes_like_instances(pool):
    """Fresh schema + several independent runners at once: one applies, none fail."""
    import asyncio

    from app.agent_builder.store import TenantAgentsSchema

    await pool.execute("DROP SCHEMA agents CASCADE")
    results = await asyncio.gather(*(TenantAgentsSchema().ensure(pool, force=True) for _ in range(4)))
    from app.agent_builder.store.schema import load_migrations

    n = len(load_migrations())  # every shipped migration is applied exactly once, by exactly one runner
    assert sorted(len(r) for r in results) == [0, 0, 0, n]
    assert await pool.fetchval("SELECT count(*) FROM agents.schema_migrations") == n


async def _has_embedding(pool):
    return await pool.fetchval(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='agents' "
        "AND table_name='resource_chunk' AND column_name='embedding')"
    )


async def test_pgvector_added_when_enabled_later(pool):
    """pgvector missing at first ensure, enabled afterwards: next ensure adds column + index."""
    from app.agent_builder.store import TenantAgentsSchema

    if not await pool.fetchval("SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='vector')"):
        pytest.skip("pgvector not installed in the test database")
    await pool.execute("DROP EXTENSION IF EXISTS vector CASCADE")  # simulate: not enabled yet
    # block auto-creation so the "not enabled" state really holds during the first ensure
    await pool.execute("DROP SCHEMA agents CASCADE")
    from app.agent_builder.store.schema import MIGRATIONS_DIR
    import shutil, tempfile, pathlib

    with tempfile.TemporaryDirectory() as t:
        d = pathlib.Path(t) / "agents"
        shutil.copytree(MIGRATIONS_DIR, d)
        (d / "pgvector.sql").write_text("SELECT 1;\n")  # runner variant that does not enable pgvector
        await TenantAgentsSchema(d).ensure(pool, force=True)
    assert not await _has_embedding(pool)
    # Seth enables pgvector; the regular ensure (real pgvector.sql) now adds column and index
    await pool.execute("CREATE EXTENSION vector")
    applied = await TenantAgentsSchema().ensure(pool, force=True)
    assert applied == []  # no migration file was needed
    assert await _has_embedding(pool)
    assert await pool.fetchval("SELECT to_regclass('agents.resource_chunk_embedding_idx') IS NOT NULL")


async def test_embedding_added_by_ensure_when_extension_auto_creatable(pool):
    from app.agent_builder.store import TenantAgentsSchema

    if not await pool.fetchval("SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='vector')"):
        pytest.skip("pgvector not installed in the test database")
    await pool.execute("DROP EXTENSION IF EXISTS vector CASCADE")
    await TenantAgentsSchema().ensure(pool, force=True)
    assert await _has_embedding(pool)
