"""Masters read from a connected system (QuickBooks, ...) instead of a form, for ``find_record``.

A master (``RecordSource``) with an ``entity`` and a ``connector_id`` is read through the API's record sources
(``POST /api/connector/{id}/records/lookup``), which pick the provider for the connection's system and answer with the standard field
names (the EZOFIS PO Master labels). So the agent reads a QuickBooks purchase order exactly like an entry of the PO Master form.

The lookup reaches the tools as ``ToolServices.connector_records`` (built by ``api.build_runner``); tests hand in a fake.
"""
from __future__ import annotations

from typing import Any, Awaitable, Callable

# lookup(tenant_id=, connector_id=, entity=, key_field=, value=, limit=) -> {"found", "count", "records"} or {"error"}
ConnectorRecords = Callable[..., Awaitable[dict[str, Any]]]


def ezofis_connector_records(ezofis: Any) -> ConnectorRecords:
    """A lookup over ``EzofisClient.lookup_connector_records`` (the service token, scoped to the run's tenant)."""

    async def lookup(*, tenant_id: str, connector_id: str, entity: str, key_field: str, value: str, limit: int) -> dict[str, Any]:
        return await ezofis.lookup_connector_records(
            tenant_id=tenant_id, connector_id=connector_id, entity=entity, key_field=key_field, value=value, limit=limit
        )

    return lookup
