-- Agents module (slice A0): one audit row per lifecycle change of an agent (create, import, install from a template, rename or change of purpose,
-- archive, restore, delete). Separate from agents.agent_edit_audit on purpose: that table cascades with the agent and only knows the
-- save / rollback / settings actions, and a delete must leave its own audit row behind. No FK to agents.agent.
-- Rows hold names and short values only: never instructions text, documents, secrets or outputs.
CREATE TABLE IF NOT EXISTS agents.agent_lifecycle_audit (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   TEXT NOT NULL,
    agent_id    UUID,
    agent_slug  TEXT NOT NULL,
    action      TEXT NOT NULL,   -- create | import | install_template | update | archive | restore | delete
    actor       TEXT NOT NULL,
    actor_role  TEXT,
    before      JSONB NOT NULL DEFAULT '{}'::jsonb,
    after       JSONB NOT NULL DEFAULT '{}'::jsonb,
    detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
    at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_lifecycle_audit_tenant_idx ON agents.agent_lifecycle_audit (tenant_id, at DESC);
CREATE INDEX IF NOT EXISTS agent_lifecycle_audit_slug_idx ON agents.agent_lifecycle_audit (tenant_id, agent_slug, at DESC);
