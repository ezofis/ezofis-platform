"""Versioned, idempotent schema management for ``agents.*`` in a tenant database.

Files ``db/tenant/agents/NNNN_*.sql`` are applied in order, each in its own
transaction, and recorded in ``agents.schema_migrations`` with a checksum.
Applied files must never be edited (a changed checksum raises
``SchemaChecksumError``); add a new numbered file instead.

``db/tenant/agents/pgvector.sql`` is a *repeatable* step run on every slow-path
ensure (once per process per tenant DB, not recorded): it adds the embedding
column and hnsw index whenever pgvector is available, so enabling the extension
later is picked up automatically.
"""
from __future__ import annotations

import hashlib
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("orchestrator.agent_builder")

MIGRATIONS_DIR = Path(__file__).resolve().parents[3] / "db" / "tenant" / "agents"
REPEATABLE_FILE = "pgvector.sql"
_FILE_RE = re.compile(r"^(\d{4})_[a-z0-9_]+\.sql$")
LOCK_NAME = "agents_schema"

_BOOTSTRAP_SQL = """
CREATE SCHEMA IF NOT EXISTS agents;
CREATE TABLE IF NOT EXISTS agents.schema_migrations (
    version    TEXT PRIMARY KEY,
    checksum   TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
"""


class SchemaChecksumError(RuntimeError):
    """An already-applied migration file was edited."""


@dataclass(frozen=True)
class MigrationFile:
    version: str  # file stem, e.g. "0001_core"
    path: Path
    sql: str
    checksum: str


def _checksum(sql: str) -> str:
    # normalise line endings so a Windows checkout hashes the same as Linux
    return hashlib.sha256(sql.replace("\r\n", "\n").encode("utf-8")).hexdigest()


def load_migrations(directory: Path = MIGRATIONS_DIR) -> list[MigrationFile]:
    files = []
    for p in sorted(directory.glob("*.sql")):
        if p.name == REPEATABLE_FILE:
            continue
        if not _FILE_RE.match(p.name):
            raise ValueError(f"migration file {p.name!r} must be named NNNN_name.sql (lowercase)")
        sql = p.read_text(encoding="utf-8").replace("\r\n", "\n")
        files.append(MigrationFile(p.stem, p, sql, _checksum(sql)))
    prefixes = [f.version[:4] for f in files]
    if len(prefixes) != len(set(prefixes)):
        raise ValueError("duplicate migration number in " + str(directory))
    return files


class TenantAgentsSchema:
    """``await TenantAgentsSchema().ensure(pool)`` is safe to call on every request."""

    def __init__(self, directory: Path = MIGRATIONS_DIR):
        self._dir = directory
        # id(pool) -> pool. The strong reference stops id() being reused by another
        # pool after garbage collection (asyncpg pools are not weak-referenceable).
        self._ensured: dict[int, Any] = {}

    def forget(self, pool: Any) -> None:
        self._ensured.pop(id(pool), None)

    async def ensure(self, pool: Any, *, force: bool = False) -> list[str]:
        """Apply missing migrations. Returns the versions applied by this call.

        Fast path: a pool already ensured in this process returns immediately.
        Concurrent callers (other processes, backfill script) serialise on a
        session-level advisory lock and see each other's work.
        """
        if not force and id(pool) in self._ensured:
            return []
        migrations = load_migrations(self._dir)
        repeatable = self._dir / REPEATABLE_FILE
        applied_now: list[str] = []
        async with pool.acquire() as conn:
            await conn.execute("SELECT pg_advisory_lock(hashtext($1))", LOCK_NAME)
            try:
                await conn.execute(_BOOTSTRAP_SQL)
                done = {
                    r["version"]: r["checksum"]
                    for r in await conn.fetch("SELECT version, checksum FROM agents.schema_migrations")
                }
                for m in migrations:
                    if m.version in done:
                        if done[m.version] != m.checksum:
                            raise SchemaChecksumError(
                                f"agents migration {m.version} was edited after it was applied "
                                "(checksum mismatch); never edit an applied file, add a new one"
                            )
                        continue
                    async with conn.transaction():
                        await conn.execute(m.sql)
                        await conn.execute(
                            "INSERT INTO agents.schema_migrations (version, checksum) VALUES ($1, $2)",
                            m.version, m.checksum,
                        )
                    applied_now.append(m.version)
                if repeatable.exists():
                    async with conn.transaction():
                        await conn.execute(repeatable.read_text(encoding="utf-8"))
            finally:
                await conn.execute("SELECT pg_advisory_unlock(hashtext($1))", LOCK_NAME)
        self._ensured[id(pool)] = pool
        if applied_now:
            logger.info("agents_schema_migrated", extra={"applied": applied_now})
        return applied_now


_default = TenantAgentsSchema()


async def ensure_schema(pool: Any, *, force: bool = False) -> list[str]:
    """Thin wrapper over the process-wide ``TenantAgentsSchema``."""
    return await _default.ensure(pool, force=force)


def reset_ensured_cache() -> None:
    _default._ensured = {}
