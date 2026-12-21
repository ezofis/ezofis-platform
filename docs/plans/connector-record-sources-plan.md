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
2. Agents service: `find_record` can read from a connection through these routes.
3. Agent node settings + designer: pick a connection as a record source.
4. AP Invoice definition marks its PO source as `purchase_order`; eval, publish, release.
5. Signup: QuickBooks AP setup uses the AP Invoice step.
6. More providers: QuickBooks vendors, SAP, Sage, HANA. An MCP server or a unified accounting API could be one more provider.

Testing needs a QuickBooks sandbox company connected on a nonprod tenant.
