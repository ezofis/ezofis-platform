"""Create/upgrade schema ``agents`` (Agent Builder) in tenant databases.

    python scripts/apply_tenant_agents_schema.py --dry-run            # list targets, connect to nothing
    python scripts/apply_tenant_agents_schema.py --tenant <tenant-id>
    python scripts/apply_tenant_agents_schema.py --all [--concurrency 4]

Tenants come from catalog."Tenants" (active only, CATALOG_DATABASE_URL). Each tenant
DB is the catalog ConnectionString first, the derived ezofis_Tenant_<8 hex> name
second. One line per tenant (ok / failed / skipped + reason); exit code 1 if any
failed. Idempotent, safe to re-run. Connection strings and passwords are never
printed. Not imported by the app. Lazy ensure at first use covers tenants this
script misses.
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import asyncpg

from app.agent_builder.store.provision import resolve_target, run_backfill
from app.catalog.url import catalog_pool_kwargs, normalize_catalog_url
from app.config import Settings

_TENANTS_SQL = """
SELECT "Id"::text AS id, "Name" AS name, "ConnectionString" AS connection_string
FROM catalog."Tenants"
WHERE coalesce("IsActive", true) = true
ORDER BY "Name" ASC NULLS LAST
"""


def _norm(tid: str) -> str:
    return tid.replace("-", "").strip().lower()


async def _connect(dsn: str):
    return await asyncpg.create_pool(
        normalize_catalog_url(dsn), min_size=1, max_size=2, command_timeout=120, **catalog_pool_kwargs(dsn)
    )


async def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    scope = ap.add_mutually_exclusive_group()
    scope.add_argument("--tenant", help="one tenant id (UUID)")
    scope.add_argument("--all", action="store_true", help="all active tenants")
    ap.add_argument("--dry-run", action="store_true", help="resolve and list targets only; connect to no tenant DB")
    ap.add_argument("--concurrency", type=int, default=4)
    args = ap.parse_args(argv)
    if not (args.tenant or args.all or args.dry_run):
        ap.error("give --tenant ID, --all or --dry-run")

    settings = Settings()
    catalog_url = (settings.catalog_database_url or "").strip()
    if not catalog_url:
        print("CATALOG_DATABASE_URL is not set", file=sys.stderr)
        return 2
    base_url = (settings.ap_tenant_db_base_url or "").strip() or settings.database_url
    conn = await asyncpg.connect(normalize_catalog_url(catalog_url), **catalog_pool_kwargs(catalog_url))
    try:
        rows = [dict(r) for r in await conn.fetch(_TENANTS_SQL)]
    finally:
        await conn.close()
    if args.tenant:
        rows = [r for r in rows if _norm(r["id"]) == _norm(args.tenant)]
        if not rows:
            print(f"tenant {args.tenant} not found or not active in the catalog", file=sys.stderr)
            return 2

    targets = [resolve_target(r, base_url=base_url, prefix=settings.ap_tenant_db_prefix) for r in rows]
    if args.dry_run:
        for t in targets:
            how = t.source if t.dsn else f"SKIP ({t.skip_reason})"
            print(f"dry-run {t.tenant_id} ({t.name}): {how}")
        print(f"{len(targets)} tenant(s); nothing was changed")
        return 0

    results = await run_backfill(targets, _connect, concurrency=args.concurrency, on_result=lambda r: print(r.line(), flush=True))
    counts = {s: sum(1 for r in results if r.status == s) for s in ("ok", "failed", "skipped")}
    print(f"done: {counts['ok']} ok, {counts['failed']} failed, {counts['skipped']} skipped")
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
