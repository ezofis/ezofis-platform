-- Agent Builder -- migration 0003: BYO models get an explicit reasoning-model flag. Idempotent. NEVER EDIT once applied.
-- NULL = unknown: the runner falls back to guessing from the deployment name (gpt-5*, gpt-6*, o1/o3/o4...).
-- TRUE/FALSE = the tenant says so (needed for Azure deployments with custom names).
ALTER TABLE agents.tenant_model ADD COLUMN IF NOT EXISTS is_reasoning_model BOOLEAN;
