"""Apply the agent-builder schema (tenant DB, schema ``agents``), idempotently."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

logger = logging.getLogger("orchestrator.agent_builder")

MIGRATION_PATH = Path(__file__).resolve().parents[3] / "db" / "migrations" / "0014_create_agent_builder_tables.sql"

# Arbitrary constant: serialises concurrent first-use DDL across app instances.
_ADVISORY_LOCK_KEY = 7_204_001_459


def migration_sql() -> str:
    return MIGRATION_PATH.read_text(encoding="utf-8")


async def ensure_schema(pool: Any) -> None:
    """Create/upgrade ``agents.*``. Safe to call repeatedly and concurrently.

    The script is one multi-statement batch (it has ``$$`` function bodies, so it
    must not be split on ``;``); asyncpg runs a parameterless ``execute`` as a
    simple-query batch. A transaction-level advisory lock stops two instances
    from racing on CREATE TRIGGER / CREATE EXTENSION at first start.
    """
    sql = migration_sql()
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock($1)", _ADVISORY_LOCK_KEY)
            await conn.execute(sql)
    logger.info("agent_builder_schema_ready")
