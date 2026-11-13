"""Making sure schema ``agents`` exists in a tenant database, from inside the running service.

Two triggers, one mechanism (``TenantAgentsSchema.ensure``: versioned files, checksums, session advisory lock, so several
instances starting together never race):

* **lazy** (default): ``TenantSchemaGate.ensure`` is called the first time an Agent Builder endpoint uses a tenant database.
* **startup** (``AGENT_BUILDER_SCHEMA_MODE=startup``): additionally a background task walks the active catalog tenants after
  boot (``ensure_known_tenants``). It never blocks the boot and never raises.

``AGENT_BUILDER_SCHEMA_MODE=off`` means the service never changes a tenant database.

A failure is confined to the tenant it happened in: the gate remembers it for ``retry_after_s`` (so a broken tenant database is
not hammered by every request), raises ``AgentBuilderUnavailable`` with a message that is safe to show, and other tenants are
untouched. Connection strings, passwords and full driver messages are never logged (``provision.redact``).
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Callable, Optional

from app.agent_builder.store.provision import TenantResult, redact
from app.agent_builder.store.schema import SchemaChecksumError, TenantAgentsSchema

logger = logging.getLogger("orchestrator.agent_builder")

MODES = ("lazy", "startup", "off")


class AgentBuilderUnavailable(RuntimeError):
    """The tenant's ``agents`` schema is not usable right now. ``str(exc)`` is safe to return to a caller."""


def normalize_mode(value: Optional[str]) -> str:
    v = (value or "lazy").strip().lower()
    if v not in MODES:
        logger.warning("agent_builder_schema_mode_invalid", extra={"value": v[:20], "using": "lazy"})
        return "lazy"
    return v


def _norm(tenant_id: str) -> str:
    return (tenant_id or "").replace("-", "").strip().lower()


def _record_metric(result: str) -> None:
    try:
        from app.agent_builder import observability

        observability.record_schema_ensure(result)
    except Exception:  # noqa: BLE001 - metrics never break a request
        pass


class TenantSchemaGate:
    """Per-process gate in front of ``TenantAgentsSchema.ensure`` with failure memory."""

    def __init__(
        self,
        mode: str = "lazy",
        *,
        schema: Optional[TenantAgentsSchema] = None,
        retry_after_s: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.mode = normalize_mode(mode)
        self._schema = schema or TenantAgentsSchema()
        self._retry = max(0.0, float(retry_after_s))
        self._clock = clock
        self._ok: set[str] = set()
        self._ids: dict[str, str] = {}  # normalised -> tenant id as given (needed to find the database again)
        self._failed: dict[str, tuple[float, str]] = {}  # tenant -> (when, safe reason)
        self._locks: dict[str, asyncio.Lock] = {}

    # ------------------------------------------------------------ state
    def snapshot(self) -> dict[str, Any]:
        return {"mode": self.mode, "tenants_ready": len(self._ok), "tenants_failing": len(self._failed)}

    def mark_ready(self, tenant_id: str) -> None:
        key = _norm(tenant_id)
        self._ok.add(key)
        self._ids[key] = tenant_id
        self._failed.pop(key, None)

    def ready_tenant_ids(self) -> list[str]:
        return list(self._ids.values())

    # ----------------------------------------------------------- ensure
    async def ensure(self, pool: Any, tenant_id: str) -> None:
        """Returns when the schema is applied; raises ``AgentBuilderUnavailable`` otherwise (never any other error)."""
        key = _norm(tenant_id)
        if self.mode == "off":
            raise AgentBuilderUnavailable("Agent Builder schema management is switched off on this server.")
        if key in self._ok:
            return
        failed = self._failed.get(key)
        if failed is not None and self._clock() - failed[0] < self._retry:
            raise AgentBuilderUnavailable(failed[1])
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            if key in self._ok:
                return
            failed = self._failed.get(key)
            if failed is not None and self._clock() - failed[0] < self._retry:
                raise AgentBuilderUnavailable(failed[1])
            try:
                applied = await self._schema.ensure(pool)
            except SchemaChecksumError:
                reason = "The Agent Builder schema in this tenant database was modified and needs an administrator."
                self._fail(key, tenant_id, reason, "SchemaChecksumError", "")
            except Exception as exc:  # noqa: BLE001 - confined to this tenant
                reason = "The Agent Builder database for this tenant is temporarily unavailable."
                self._fail(key, tenant_id, reason, type(exc).__name__, redact(str(exc)))
            self.mark_ready(tenant_id)
            _record_metric("ok")
            if applied:
                logger.info("agent_builder_schema_applied", extra={"tenant_id": tenant_id, "applied": applied})

    def _fail(self, key: str, tenant_id: str, reason: str, err_type: str, detail: str) -> None:
        self._failed[key] = (self._clock(), reason)
        _record_metric("failed")
        logger.error("agent_builder_schema_ensure_failed", extra={"tenant_id": tenant_id, "error_type": err_type, "error": detail[:160]})
        raise AgentBuilderUnavailable(reason)


# ------------------------------------------------------------ known tenants at startup
async def ensure_known_tenants(
    catalog_pool: Any, *, base_url: str, prefix: str, connect: Callable[[str], Any], concurrency: int = 2,
    gate: Optional[TenantSchemaGate] = None,
) -> dict[str, int]:
    """Background pass: apply the schema to every active catalog tenant. Never raises; one line per tenant in the log."""
    from app.agent_builder.store.provision import list_active_tenants, resolve_target, run_backfill

    counts = {"ok": 0, "failed": 0, "skipped": 0}
    try:
        async with catalog_pool.acquire() as conn:
            rows = await list_active_tenants(conn)
        targets = [resolve_target(r, base_url=base_url, prefix=prefix) for r in rows]

        def on_result(r: TenantResult) -> None:
            level = logging.WARNING if r.status == "failed" else logging.INFO
            logger.log(level, "agent_builder_schema_startup_tenant", extra={"tenant_id": r.tenant_id, "status": r.status, "detail": redact(r.detail, 120)})
            if r.status == "ok" and gate is not None:
                gate.mark_ready(r.tenant_id)
            _record_metric("ok" if r.status == "ok" else "failed" if r.status == "failed" else "skipped")

        results = await run_backfill(targets, connect, concurrency=concurrency, on_result=on_result)
        for r in results:
            counts[r.status] += 1
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - startup help only; the lazy path still works
        logger.error("agent_builder_schema_startup_failed", extra={"error_type": type(exc).__name__, "error": redact(str(exc), 120)})
    else:
        logger.info("agent_builder_schema_startup_done", extra=counts)
    return counts
