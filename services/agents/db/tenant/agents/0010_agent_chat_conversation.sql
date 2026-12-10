-- Conversations that fill a request form through a chat agent (contracts/agent-builder/chat-api.md). One row per conversation; each
-- belongs to the person who started it, for one workflow and one published agent version.
CREATE TABLE IF NOT EXISTS agents.agent_chat_conversation (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     TEXT NOT NULL,
    workflow_id   TEXT NOT NULL,
    actor         TEXT NOT NULL,
    agent_id      UUID NOT NULL REFERENCES agents.agent(id) ON DELETE CASCADE,
    version_id    UUID NOT NULL,
    form          JSONB NOT NULL,                     -- the fields the agent may fill, as the API described them
    turns         JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{inputs, output, status}]
    answer        JSONB,                              -- the answer of the last finished turn
    running_since TIMESTAMPTZ,                        -- set while a turn runs
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_chat_conversation_actor_idx ON agents.agent_chat_conversation (tenant_id, actor, created_at);
