-- Chat agents (conversational forms) are a new agent kind.
ALTER TABLE agents.agent DROP CONSTRAINT IF EXISTS agent_kind_check;
ALTER TABLE agents.agent ADD CONSTRAINT agent_kind_check
    CHECK (kind IN ('extract', 'classify', 'decide', 'generate', 'chat'));
