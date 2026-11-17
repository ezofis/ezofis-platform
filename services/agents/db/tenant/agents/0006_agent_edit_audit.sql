-- Draft/save control plane (P4-0): one audit row per save, rollback and setting change of an agent definition, and a small per-tenant
-- settings table (today: "evaluation_gate", whether a Save needs a passing evaluation before it goes live).
CREATE TABLE IF NOT EXISTS agents.agent_edit_audit (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      TEXT NOT NULL,
    agent_id       UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    action         TEXT NOT NULL CHECK (action IN ('save', 'rollback', 'settings')),
    section        TEXT,
    version_id     UUID,          -- no FK: a draft can be deleted, the audit row stays
    version_number INT,
    actor          TEXT NOT NULL,
    actor_role     TEXT,
    note           TEXT,
    before_hash    TEXT,
    after_hash     TEXT,
    outcome        TEXT NOT NULL, -- published | draft | unchanged | rolled_back | settings
    detail         JSONB NOT NULL DEFAULT '{}'::jsonb,
    at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_edit_audit_agent_idx ON agents.agent_edit_audit (agent_id, at DESC);

CREATE TABLE IF NOT EXISTS agents.tenant_setting (
    tenant_id  TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      JSONB NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, key)
);
