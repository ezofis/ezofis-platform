"""Connected-system tools (``AgentDefinition.connector_tools``): masters read live from QuickBooks, ... instead of a form or a table.

A connected-system tool (for example "QuickBooks: Find purchase order") is chosen once, on the agent. For a run, ``resolve_connector_tools``
points the master it serves (``po_master``) at the tenant's connection: ``find_record`` then asks the API's record sources
(``POST /api/connector/{id}/records/lookup``), which pick the provider for the connection's system and answer with the standard field names
(the EZOFIS PO Master labels). So the model, the instructions and the checks work exactly as with the PO Master form or a table.

Read only. A master read from a connection has no form and no table, so the steps that follow (``overrides.resolve_text_search`` and
``resolve_sandbox_records``, which keep word search and the sandbox ``add_record`` only for a master in a table) switch both off for it: a
run can never write to QuickBooks.

The lookup reaches ``find_record`` as ``ToolServices.connector_records`` (built by ``api.build_runner`` over the API client); tests hand in a
fake.
"""
from __future__ import annotations

from typing import Any, Awaitable, Callable

from app.agent_builder.definition import AgentDefinition

# lookup(tenant_id=, connector_id=, entity=, key_field=, value=, limit=) -> {"found", "count", "records"} or {"error"}
ConnectorRecords = Callable[..., Awaitable[dict[str, Any]]]

# What a master loses when it is read from a connection: its own form or table.
_NOT_FOR_A_CONNECTION = ("form", "form_id", "table_id", "lookup_table")


def resolve_connector_tools(definition: AgentDefinition) -> AgentDefinition:
    """The definition a run uses: each master served by a switched-on connected-system tool with a connection is read from that connection.

    Applied after the workflow step's ``record_sources`` override, so the agent's tool wins over a table the step chose. A tool without a
    connection (for example an agent released to another tenant, before that tenant chose its own) leaves the master as it is.
    """
    tools = [t for t in (definition.connector_tools or []) if t.enabled and t.connection_id]
    if not tools:
        return definition
    data = definition.to_dict()
    by_master = {t.master: t for t in tools}
    records = []
    for r in data.get("records") or []:
        tool = by_master.get(r.get("name"))
        if tool is not None:
            r = {k: v for k, v in r.items() if k not in _NOT_FOR_A_CONNECTION}
            r.update(connector_id=tool.connection_id, entity=tool.spec.entity, key_fields=list(tool.spec.key_fields))
        records.append(r)
    data["records"] = records
    lines = [f"## Read live from {tools[0].system_name if len(tools) == 1 else 'connected systems'}"]
    for t in tools:
        keys = " or ".join(f'"{k}"' for k in t.spec.key_fields)
        lines.append(
            f"- `{t.master}` is read live from {t.system_name} (find_record source `{t.master}`). Search it only by {keys}, with the value "
            "exactly as printed on the document. Nothing can be added to it.")
    data["instructions"] = data["instructions"].rstrip() + "\n\n" + "\n".join(lines)
    return AgentDefinition.model_validate(data)


def ezofis_connector_records(ezofis: Any) -> ConnectorRecords:
    """A lookup over ``EzofisClient.lookup_connector_records`` (the service token, scoped to the run's tenant)."""

    async def lookup(*, tenant_id: str, connector_id: str, entity: str, key_field: str, value: str, limit: int) -> dict[str, Any]:
        return await ezofis.lookup_connector_records(
            tenant_id=tenant_id, connector_id=connector_id, entity=entity, key_field=key_field, value=value, limit=limit)

    return lookup
