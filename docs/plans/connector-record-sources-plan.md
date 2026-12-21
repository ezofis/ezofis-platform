# Connector record sources (generic external lookups)

Goal: an Agent Builder agent (first AP Invoice) reads business records — a purchase order now, vendors later —
from any connected system (QuickBooks, SAP, Sage, HANA, ...) the same way it reads an EZOFIS master form.

## How it works

- One API contract for every system:
  - `GET  /api/connector/{id}/records` — which records the connection supplies, their key fields and standard field names.
  - `POST /api/connector/{id}/records/lookup` — `{ "entity": "purchase_order", "keyField": "PO Number", "value": "1001", "limit": 5 }`
    returns `{ entity, found, count, records[] }`.
- Standard field names are the EZOFIS PO Master form labels (`StandardPurchaseOrder` in
  `Workflow.Application/Connectors/ConnectorRecordSources.cs`), lines under `PO Line Item`.
- One `IConnectorRecordProvider` per system, picked by the connector's `ProviderCode`
  (`Workflow.Infrastructure/Services/RecordSources/`). A new system = a new provider class + one DI line; callers do not change.
- `ConnectorRecordSourceService` checks the request first (entity, key field, value length, limit 1–20).
- Both routes are read-only, open to the agents service (`contracts/service-routes.json`) and listed as MCP tools
  (`connector_records_describe`, `connector_records_lookup`).
- The old AP AGENT endpoints (`/quickbooks/purchase-orders/lookup`, ...) are unchanged.

## Steps

1. API contract + QuickBooks purchase-order provider (this doc's PR).
2. Agents service: a read-only "connected system" tool kind in the agent definition (action `find purchase order`,
   the connection), which calls these routes. It never writes to the connected system.
3. Agent Builder: the agent's Tools get "+ Connected system": choose the system (with its brand icon), the action,
   the connection ("+ Add connection" reuses the sign-in of Settings > Tables), test a lookup, save. No separate
   Connectors page and no new workflow step setting.
4. AP Invoice uses the tool when it is added (otherwise its PO master table, as today); eval, publish, release.
5. Signup: QuickBooks AP setup uses the AP Invoice step.
6. More providers: SAP S/4HANA (SAP BTP) and SAP HANA Cloud (their lookups exist), QuickBooks vendors, then other
   systems. An MCP server or a unified accounting API could be one more provider.

Testing needs a QuickBooks sandbox company connected on a nonprod tenant.
