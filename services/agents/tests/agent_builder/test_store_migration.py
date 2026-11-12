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
