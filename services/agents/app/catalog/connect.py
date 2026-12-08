"""Connect to the catalog database at startup, with a few retries.

Without the catalog the service falls back to its own orchestrator database, which has no ``catalog."Tenants"`` and none
of the tenants' model choices: tenant pickers come back empty and agents run on the system default model. A brief database
hiccup while the service restarts (a deploy, the server at its connection limit) used to cause that until the next restart,
so the connection is now tried a few times before giving up. ``catalog_state`` is shown on ``/health``.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Awaitable, Callable, Optional

logger = logging.getLogger("orchestrator.catalog")

CONNECTED = "connected"
FALLBACK = "fallback"  # a catalog URL is set but it could not be reached: running on the orchestrator database
NOT_CONFIGURED = "not_configured"


async def connect_catalog_pool(
    create_pool: Callable[[], Awaitable[Any]],
    *,
    attempts: int,
    retry_s: float,
    sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
) -> Optional[Any]:
    """``create_pool()`` up to ``attempts`` times (at least once), waiting ``retry_s * n`` seconds after failure n.
    Returns the pool, or None when every attempt failed (each failure is logged without the URL)."""
    total = max(1, int(attempts))
    for n in range(1, total + 1):
        try:
            pool = await create_pool()
        except Exception as exc:  # noqa: BLE001 - any connect error is retried; the type is logged
            logger.warning(
                "catalog_db_connect_failed",
                extra={"error_type": type(exc).__name__, "attempt": n, "attempts": total},
            )
            if n < total:
                await sleep(max(0.0, float(retry_s)) * n)
            continue
        if n > 1:
            logger.info("catalog_db_connected_after_retry", extra={"attempt": n})
        return pool
    logger.error(
        "catalog_db_unavailable_using_fallback",
        extra={"attempts": total, "detail": "tenant lists and tenant model choices are unavailable until a restart"},
    )
    return None


def catalog_state(configured: bool, pool: Optional[Any]) -> str:
    if not configured:
        return NOT_CONFIGURED
    return CONNECTED if pool is not None else FALLBACK
