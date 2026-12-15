"""Catalog migration 0014 and the seed on a REAL PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL).

Uses the public schema of that scratch database; its catalog_* tables are DROPPED first. Never point it at a shared database."""
import pytest

from app.catalog import store as store_mod
from app.catalog.store import CatalogStore
from app.llm.model_presets import MODEL_PRESETS
from tests.agent_builder.conftest import DB_URL, needs_db

pytestmark = needs_db


@pytest.fixture
async def conn():
    import asyncpg

    c = await asyncpg.connect(DB_URL)
    try:
        for t in ("catalog_tenant_agent_models", "catalog_tenant_models", "catalog_models", "catalog_agents"):
            await c.execute(f"DROP TABLE IF EXISTS {t} CASCADE")
        yield c
    finally:
        await c.close()


async def test_ensure_schema_twice_and_seed_luna(conn):
    store = CatalogStore(conn)
    await store.ensure_schema()
    await store.ensure_schema()  # idempotent
    await store.seed_defaults(MODEL_PRESETS, None)
    await store.seed_defaults(MODEL_PRESETS, None)
    rows = {r["slug"]: r for r in await conn.fetch("SELECT slug, api_style, reasoning_effort FROM catalog_models")}
    assert rows["gpt-6-luna"]["api_style"] == "responses" and rows["gpt-6-luna"]["reasoning_effort"] == "low"
    assert rows["gpt-6-sol"]["api_style"] == "responses" and rows["gpt-6-sol"]["reasoning_effort"] == "medium"
    assert all(r["api_style"] == "chat" and r["reasoning_effort"] is None for s, r in rows.items() if s not in ("gpt-6-luna", "gpt-6-sol"))


async def test_legacy_table_without_columns_is_upgraded_and_existing_rows_keep_behaviour(conn):
    migrations = store_mod._MIGRATIONS
    for path in migrations[:-1]:  # everything before 0014 = the schema as it was
        for stmt in store_mod._split_sql(path.read_text(encoding="utf-8")):
            await conn.execute(stmt)
    await conn.execute(
        "INSERT INTO catalog_models (id, slug, label, model, api_base, api_key, enabled, sort_order) "
        "VALUES (gen_random_uuid(), 'gpt-6-luna', 'gpt-6-luna', 'azure/gpt-6-luna', 'https://x', 'k', TRUE, 0), "
        "(gen_random_uuid(), 'gpt-4.1-mini', 'gpt-4.1-mini', 'azure/gpt-4.1-mini', 'https://x', 'k', TRUE, 1)"
    )
    store = CatalogStore(conn)
    await store.ensure_schema()
    rows = {r["slug"]: r for r in await conn.fetch("SELECT slug, api_style, reasoning_effort FROM catalog_models")}
    assert rows["gpt-4.1-mini"]["api_style"] == "chat" and rows["gpt-6-luna"]["api_style"] == "chat"  # defaults after the migration
    await store.seed_defaults(MODEL_PRESETS, None)  # the seed corrects the never-edited luna row
    rows = {r["slug"]: r for r in await conn.fetch("SELECT slug, api_style, reasoning_effort FROM catalog_models")}
    assert (rows["gpt-6-luna"]["api_style"], rows["gpt-6-luna"]["reasoning_effort"]) == ("responses", "low")
    assert rows["gpt-4.1-mini"]["api_style"] == "chat"


async def test_admin_edit_survives_restart_seed_and_constraints_hold(conn):
    import asyncpg

    store = CatalogStore(conn)
    await store.ensure_schema()
    await store.seed_defaults(MODEL_PRESETS, None)
    luna = next(m for m in await store.list_models() if m["slug"] == "gpt-6-luna")
    await store.update_model(luna["id"], api_style="chat", clear_reasoning_effort=True)
    await store.seed_defaults(MODEL_PRESETS, None)
    after = next(m for m in await store.list_models() if m["slug"] == "gpt-6-luna")
    assert (after["api_style"], after["reasoning_effort"]) == ("chat", None)
    with pytest.raises(asyncpg.CheckViolationError):
        await conn.execute("UPDATE catalog_models SET api_style = 'bogus' WHERE slug = 'gpt-6-luna'")
    with pytest.raises(asyncpg.CheckViolationError):
        await conn.execute("UPDATE catalog_models SET reasoning_effort = 'extreme' WHERE slug = 'gpt-6-luna'")
