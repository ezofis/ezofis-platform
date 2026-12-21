-- Prompt agent prompts: one per tenant, workflow and step (classification / ocr_to_json).
-- Target: catalog DB. The app also runs this on startup (CREATE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS prompt_agent_prompt (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    step TEXT NOT NULL,
    prompt TEXT NOT NULL,
    model TEXT,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_prompt_agent_prompt_active
    ON prompt_agent_prompt (lower(tenant_id), lower(workflow_id), lower(step))
    WHERE active;
