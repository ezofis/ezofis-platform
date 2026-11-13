"""Backfill logic for ``scripts/apply_tenant_agents_schema.py`` (kept importable so
it can be unit tested without a catalog or real tenant databases).

Never logs or returns connection strings or passwords.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.store.schema import TenantAgentsSchema
from app.ap_skills.tenant_db import DEFAULT_TENANT_DB_PREFIX, replace_database_name, tenant_database_name
from app.catalog.url import asyncpg_url_from_connection_string

_SECRET_RE = re.compile(r"(postgres(?:ql)?(?:\+\w+)?://\S+|(?i:password|pwd)\s*=\s*\S+)")


def redact(text: str, limit: int = 160) -> str:
    return _SECRET_RE.sub("<redacted>", text or "").replace("\n", " ")[:limit]


@dataclass(frozen=True)
class TenantTarget:
    tenant_id: str
    name: str
    dsn: Optional[str]  # secret: never print
    source: str  # "connection_string" | "derived" | "none"
    skip_reason: Optional[str] = None


@dataclass(frozen=True)
class TenantResult:
    tenant_id: str
    name: str
    status: str  # ok | failed | skipped
    detail: str = ""

    def line(self) -> str:
        label = f"{self.tenant_id} ({self.name})" if self.name else self.tenant_id
        return f"{self.status:<7} {label}" + (f": {self.detail}" if self.detail else "")


def resolve_target(
    row: dict[str, Any], *, base_url: str, prefix: str = DEFAULT_TENANT_DB_PREFIX
) -> TenantTarget:
    """Catalog ConnectionString first, derived ``ezofis_Tenant_<8 hex>`` name second."""
    tid = str(row.get("id") or "").strip()
    name = str(row.get("name") or "").strip()
    cs = str(row.get("connection_string") or "").strip()
    if cs:
        try:
            return TenantTarget(tid, name, asyncpg_url_from_connection_string(cs), "connection_string")
        except ValueError:
            pass  # unusable (e.g. SQL Server format): try the derived name
    db_name = tenant_database_name(tid, prefix=prefix)
    if db_name and base_url:
        return TenantTarget(tid, name, replace_database_name(base_url, db_name), "derived")
    reason = "no usable connection string and no derivable database name" if not cs else "connection string not PostgreSQL and no derivable database name"
    return TenantTarget(tid, name, None, "none", reason)


TENANTS_SQL = """
SELECT "Id"::text AS id, "Name" AS name, "ConnectionString" AS connection_string
FROM catalog."Tenants"
WHERE coalesce("IsActive", true) = true
ORDER BY "Name" ASC NULLS LAST
"""


async def list_active_tenants(conn: Any) -> list[dict[str, Any]]:
    return [dict(r) for r in await conn.fetch(TENANTS_SQL)]


ConnectFn = Callable[[str], Awaitable[Any]]  # dsn -> pool-like (acquire(), close())


async def run_backfill(
    targets: list[TenantTarget],
    connect: ConnectFn,
    *,
    concurrency: int = 4,
    schema: Optional[TenantAgentsSchema] = None,
    on_result: Optional[Callable[[TenantResult], None]] = None,
) -> list[TenantResult]:
    """Ensure the agents schema for every target; one failure never stops the rest."""
    schema = schema or TenantAgentsSchema()
    sem = asyncio.Semaphore(max(1, concurrency))

    async def one(t: TenantTarget) -> TenantResult:
        if t.dsn is None:
            res = TenantResult(t.tenant_id, t.name, "skipped", t.skip_reason or "no database")
        else:
            async with sem:
                pool = None
                try:
                    pool = await connect(t.dsn)
                    applied = await schema.ensure(pool, force=True)
                    res = TenantResult(
                        t.tenant_id, t.name, "ok",
                        f"{t.source}; applied {','.join(applied)}" if applied else f"{t.source}; already up to date",
                    )
                except Exception as exc:  # noqa: BLE001 - report and continue
                    res = TenantResult(t.tenant_id, t.name, "failed", f"{type(exc).__name__}: {redact(str(exc))}")
                finally:
                    if pool is not None:
                        try:
                            await pool.close()
                        except Exception:  # noqa: BLE001
                            pass
        if on_result:
            on_result(res)
        return res

    return list(await asyncio.gather(*(one(t) for t in targets)))
