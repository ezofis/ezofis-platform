-- Edit scope of an agent step: "this workflow only" is an own copy of the agent (an ordinary agent row with its own versions, tables and checks).
-- This table links the copy to the shared agent it was made from and to the workflow it serves. One live copy per (base agent, workflow).
CREATE TABLE IF NOT EXISTS agents.agent_workflow_copy (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           TEXT NOT NULL,
    copy_agent_id       UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    base_agent_id       UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    workflow_id         TEXT NOT NULL,
    base_version_number INT  NOT NULL,   -- the shared agent's live version this copy was made from or last updated to
    state               TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'archived')),
    created_by          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    archived_at         TIMESTAMPTZ,
    UNIQUE (copy_agent_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_workflow_copy_one_active_idx
    ON agents.agent_workflow_copy (tenant_id, base_agent_id, workflow_id) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS agent_workflow_copy_workflow_idx ON agents.agent_workflow_copy (tenant_id, workflow_id);

-- The audit of an agent now also records copy, promote, update-from-shared and archive.
ALTER TABLE agents.agent_edit_audit DROP CONSTRAINT IF EXISTS agent_edit_audit_action_check;
ALTER TABLE agents.agent_edit_audit ADD CONSTRAINT agent_edit_audit_action_check
    CHECK (action IN ('save', 'rollback', 'settings', 'copy_create', 'copy_update', 'copy_promote', 'copy_archive', 'copy_clone'));
