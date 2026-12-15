"""Prepared documents kept in the tenant database (``agents.prepared_document``), behind the in-memory ``PrepCache``.

A ticket's PDF is read by several agent steps and by every re-run, and the in-memory cache is empty after each restart or deploy
(and is not shared between processes). With ``AGENT_BUILDER_PREPARED_CACHE`` on, a document read once is saved here and found
again by content hash, so the slow part (table search, OCR) happens once per file per tenant.

* One database per tenant, and every row also carries ``tenant_id``: a document is never served to another tenant.
* Reading runs in a worker thread (``prepare_files``); the database pool lives on the event loop. ``SharedDocumentCache`` bridges
  the two with ``run_coroutine_threadsafe`` and a time limit.
* Never raises: a database problem is logged once per call and the file is read as usual.
"""
from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import zlib
from typing import Any, Optional

logger = logging.getLogger("orchestrator.agent_builder")

# Raise when the reader changes what it produces for the same bytes (pages, tables, headings, OCR rules): older rows are then
# simply not used any more and age out.
PREP_VERSION = 1
MAX_STORED_BYTES = 8 * 1024 * 1024  # compressed; a bigger document is read each time rather than stored


class PreparedDocumentStore:
    """``agents.prepared_document`` of one tenant database (asyncpg-style pool)."""

    def __init__(self, pool: Any, tenant_id: str):
        self._pool = pool
        self._tenant = tenant_id

    async def get(self, content_hash: str, reader: str, ocr_tag: str) -> Optional[dict[str, Any]]:
        rec = await self._pool.fetchrow(
            "SELECT document, last_used_at < now() - interval '1 day' AS stale FROM agents.prepared_document "
            "WHERE tenant_id = $1 AND content_hash = $2 AND reader = $3 AND ocr_tag = $4 AND prep_version = $5",
            self._tenant, content_hash, reader, ocr_tag, PREP_VERSION)
        if rec is None:
            return None
        if rec["stale"]:  # keeps a document in use from being cleaned up; at most one write a day per row
            await self._pool.execute(
                "UPDATE agents.prepared_document SET last_used_at = now() "
                "WHERE tenant_id = $1 AND content_hash = $2 AND reader = $3 AND ocr_tag = $4 AND prep_version = $5",
                self._tenant, content_hash, reader, ocr_tag, PREP_VERSION)
        return decode(rec["document"])

    async def put(self, content_hash: str, reader: str, ocr_tag: str, document: dict[str, Any], file_bytes: int) -> bool:
        blob = encode(document)
        if len(blob) > MAX_STORED_BYTES:
            return False
        await self._pool.execute(
            "INSERT INTO agents.prepared_document (tenant_id, content_hash, reader, ocr_tag, prep_version, document, file_bytes, pages) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING",
            self._tenant, content_hash, reader, ocr_tag, PREP_VERSION, blob, int(file_bytes), len(document.get("pages") or []))
        return True

    async def prune(self, days: int) -> int:
        """Deletes rows not used for ``days`` days (all tenants' rows in this database: it is one tenant's). Returns the count."""
        status = await self._pool.execute(
            "DELETE FROM agents.prepared_document WHERE last_used_at < now() - make_interval(days => $1)", int(days))
        try:
            return int(str(status).rsplit(" ", 1)[-1])
        except ValueError:
            return 0


def encode(document: dict[str, Any]) -> bytes:
    return zlib.compress(json.dumps(document, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8"), 6)


def decode(blob: bytes) -> dict[str, Any]:
    return json.loads(zlib.decompress(bytes(blob)).decode("utf-8"))


class SharedDocumentCache:
    """Synchronous face of a ``PreparedDocumentStore`` for the reader thread. ``get``/``put`` wait at most ``timeout_s``."""

    def __init__(self, store: PreparedDocumentStore, loop: asyncio.AbstractEventLoop, timeout_s: float = 5.0):
        self._store = store
        self._loop = loop
        self._timeout = max(0.1, float(timeout_s))

    def _call(self, what: str, coro: Any) -> Any:
        try:
            if asyncio.get_running_loop() is self._loop:  # pragma: no cover - would deadlock: only the reader thread may call
                coro.close()
                logger.warning("agent_prepared_cache_failed", extra={"op": what, "error_type": "CalledOnEventLoop"})
                return None
        except RuntimeError:
            pass  # no loop in this thread: the normal case (prepare_files runs in a worker thread)
        future = asyncio.run_coroutine_threadsafe(coro, self._loop)
        try:
            return future.result(self._timeout)
        except Exception as exc:  # noqa: BLE001 - the cache is an optimisation: read the file instead
            future.cancel()
            logger.warning("agent_prepared_cache_failed", extra={"op": what, "error_type": type(exc).__name__})
            return None

    def get(self, content_hash: str, reader: str, ocr_tag: str) -> Optional[dict[str, Any]]:
        return self._call("get", self._store.get(content_hash, reader, ocr_tag))

    def put(self, content_hash: str, reader: str, ocr_tag: str, document: dict[str, Any], file_bytes: int) -> None:
        self._call("put", self._store.put(content_hash, reader, ocr_tag, document, file_bytes))


# The run's shared cache, bound by the run-start endpoint when the setting is on; None everywhere else (scripts, other agents).
current_shared_cache: contextvars.ContextVar[Optional[SharedDocumentCache]] = contextvars.ContextVar(
    "agent_builder_shared_document_cache", default=None)


def shared_cache_for(pool: Any, tenant_id: str, settings: Any) -> Optional[SharedDocumentCache]:
    """The cache to bind for one run-start request, or None when the setting is off or there is no pool. Call on the event loop."""
    if not getattr(settings, "agent_builder_prepared_cache", False) or pool is None:
        return None
    return SharedDocumentCache(PreparedDocumentStore(pool, tenant_id), asyncio.get_running_loop(),
                               float(getattr(settings, "agent_builder_prepared_cache_timeout_s", 5.0)))
