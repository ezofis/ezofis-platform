"""Stuck-run reaper: runs left ``running``/``queued`` beyond a threshold (a crash or restart killed the process that owned
them) are marked ``failed`` with an ``abandoned: ...`` reason, so nothing waits on them forever.

* Startup sweep over the active catalog tenants (read-only check that ``agents.run`` exists first: the reaper never creates schema).
* Periodic pass over the tenants this process has used (schema gate knows them).
* Multi-instance safe: ``AgentBuilderRepository.abandon_stale_runs`` claims rows with ``FOR UPDATE SKIP LOCKED``.
* Never raises, never touches other tenants' progress when one fails.

``AGENT_BUILDER_STALE_RUN_S`` (default 3600) must stay well above a run's longest legitimate duration.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.store.provision import list_active_tenants, redact, resolve_target

logger = logging.getLogger("orchestrator.agent_builder")


async def reap_pool(pool: Any, tenant_id: str, older_than_s: float, engine_older_than_s: Optional[float] = None) -> int:
    from app.agent_builder import observability
    from app.agent_builder.store import AgentBuilderRepository

    try:
        if not await pool.fetchval("SELECT to_regclass('agents.run') IS NOT NULL"):
            return 0  # tenant without the agents schema: nothing to reap, nothing to create
        ids = await AgentBuilderRepository(pool, tenant_id).abandon_stale_runs(older_than_s, engine_older_than_s=engine_older_than_s)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("agent_builder_reaper_tenant_failed", extra={"tenant_id": tenant_id, "error_type": type(exc).__name__, "error": redact(str(exc), 120)})
        return 0
    if ids:
        logger.warning("agent_builder_runs_abandoned", extra={"tenant_id": tenant_id, "count": len(ids), "run_ids": ids[:20], "older_than_s": older_than_s})
        observability.record_abandoned(len(ids))
    return len(ids)


async def sweep_catalog(catalog_pool: Any, *, base_url: str, prefix: str, connect: Callable[[str], Awaitable[Any]], older_than_s: float, concurrency: int = 2, engine_older_than_s: Optional[float] = None) -> int:
    """One pass over every active catalog tenant with short-lived pools. Returns how many runs were abandoned."""
    sem = asyncio.Semaphore(max(1, concurrency))
    total = 0

    async def one(t: Any) -> int:
        if t.dsn is None:
            return 0
        async with sem:
            pool = None
            try:
                pool = await connect(t.dsn)
                return await reap_pool(pool, t.tenant_id, older_than_s, engine_older_than_s)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.warning("agent_builder_reaper_connect_failed", extra={"tenant_id": t.tenant_id, "error_type": type(exc).__name__, "error": redact(str(exc), 120)})
                return 0
            finally:
                if pool is not None:
                    try:
                        await pool.close()
                    except Exception:  # noqa: BLE001
                        pass

    try:
        async with catalog_pool.acquire() as conn:
            rows = await list_active_tenants(conn)
        targets = [resolve_target(r, base_url=base_url, prefix=prefix) for r in rows]
        total = sum(await asyncio.gather(*(one(t) for t in targets)))
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.error("agent_builder_reaper_sweep_failed", extra={"error_type": type(exc).__name__, "error": redact(str(exc), 120)})
    return total


async def reap_known(pools: Any, gate: Any, older_than_s: float, engine_older_than_s: Optional[float] = None) -> int:
    """Tenants this process has used (their schema is known to be in place)."""
    total = 0
    for tid in list(gate.ready_tenant_ids()):
        try:
            pool = await pools.acquire(tid)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            continue
        total += await reap_pool(pool, tid, older_than_s, engine_older_than_s)
    return total


async def prune_pool(pool: Any, tenant_id: str, days: int) -> int:
    """Deletes the tenant's kept documents (agents.prepared_document) not used for ``days`` days. Never creates schema, never raises."""
    from app.agent_builder.docprep.shared_cache import PreparedDocumentStore

    try:
        if not await pool.fetchval("SELECT to_regclass('agents.prepared_document') IS NOT NULL"):
            return 0
        deleted = await PreparedDocumentStore(pool, tenant_id).prune(days)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("agent_prepared_cache_prune_failed", extra={"tenant_id": tenant_id, "error_type": type(exc).__name__, "error": redact(str(exc), 120)})
        return 0
    if deleted:
        logger.info("agent_prepared_cache_pruned", extra={"tenant_id": tenant_id, "deleted": deleted, "days": days})
    return deleted


async def prune_known(pools: Any, gate: Any, days: int) -> int:
    """Old kept documents of the tenants this process has used."""
    total = 0
    for tid in list(gate.ready_tenant_ids()):
        try:
            pool = await pools.acquire(tid)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - that tenant is skipped this pass; reap_known logs pool problems
            continue
        total += await prune_pool(pool, tid, days)
    return total


async def run_forever(pools: Any, gate: Any, *, older_than_s: float, interval_s: float, sleep: Optional[Callable[[float], Awaitable[None]]] = None,
                      engine_older_than_s: Optional[float] = None, prepared_cache_days: Optional[int] = None) -> None:
    sleep = sleep or asyncio.sleep
    while True:
        await sleep(max(1.0, interval_s))
        try:
            await reap_known(pools, gate, older_than_s, engine_older_than_s)
            if prepared_cache_days:
                await prune_known(pools, gate, prepared_cache_days)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.error("agent_builder_reaper_pass_failed", extra={"error_type": type(exc).__name__})
