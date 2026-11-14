-- Run list for the run API (newest first per tenant, keyset paging). Idempotent.
CREATE INDEX IF NOT EXISTS run_tenant_started_idx ON agents.run (tenant_id, started_at DESC, id DESC);
