"""Fixtures for the repository tests.

They need a real PostgreSQL (with pgvector for the embedding test). Set

    AGENT_BUILDER_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/agentbuilder_test

(see tests/agent_builder/README.md). Without it the DB tests are SKIPPED. The
schema ``agents`` of that database is DROPPED and re-created, so point it at a
scratch database only.
"""
import os

import pytest

DB_URL = os.environ.get("AGENT_BUILDER_TEST_DATABASE_URL", "").strip()

needs_db = pytest.mark.skipif(not DB_URL, reason="AGENT_BUILDER_TEST_DATABASE_URL not set (real Postgres required)")


@pytest.fixture
async def pool():
    if not DB_URL:
        pytest.skip("AGENT_BUILDER_TEST_DATABASE_URL not set")
    import asyncpg

    from app.agent_builder.store import ensure_schema

    p = await asyncpg.create_pool(DB_URL, min_size=1, max_size=4)
    try:
        await p.execute("DROP SCHEMA IF EXISTS agents CASCADE")
        await ensure_schema(p, force=True)
        yield p
    finally:
        await p.close()


@pytest.fixture
def repo(pool):
    from app.agent_builder.store import AgentBuilderRepository

    return AgentBuilderRepository(pool, "tenant-a")


@pytest.fixture
def other_repo(pool):
    from app.agent_builder.store import AgentBuilderRepository

    return AgentBuilderRepository(pool, "tenant-b")
