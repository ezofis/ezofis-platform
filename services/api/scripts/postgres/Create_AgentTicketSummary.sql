-- Agent Builder P2-E: ticket summary projection (contract 4.5). Idempotent; run on a TENANT database.
-- The same DDL is ensured in code by AgentTicketSummaryStore (ApAgentJobProgress pattern), so running this script is optional.
-- No backfill: legacy tickets keep using agent_data_validation_*; only generic Agent Builder runs write here.
CREATE SCHEMA IF NOT EXISTS workflow;

CREATE TABLE IF NOT EXISTS workflow.agent_ticket_summary (
    instance_id     uuid        NOT NULL,           -- the ticket (workflow instance)
    activity_id     text        NOT NULL,           -- the agent node (block id)
    workflow_id     uuid        NOT NULL,
    node_name       text        NULL,               -- shown on summary cards
    agent_slug      text        NOT NULL,
    agent_version   integer     NOT NULL,
    run_id          uuid        NOT NULL,           -- agents.run.id (the full record lives there; history = agents.run)
    status          text        NOT NULL,           -- succeeded | review | failed | running
    outcome         text        NULL,               -- QUALIFY | NEEDS_REVIEW | ...; null while running or when failed
    insight         text        NULL,               -- one line, clipped to 120 characters by the writer
    headline_amount numeric(18,2) NULL,
    currency        text        NULL,               -- ISO 4217 or null
    reference_no    text        NULL,
    project         text        NULL,
    party           text        NULL,
    score           numeric(5,4) NULL CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (instance_id, activity_id)
);

-- list/inbox: newest first per workflow
CREATE INDEX IF NOT EXISTS ix_agent_ticket_summary_workflow_updated
    ON workflow.agent_ticket_summary (workflow_id, updated_at DESC);
-- filter by outcome tag
CREATE INDEX IF NOT EXISTS ix_agent_ticket_summary_outcome
    ON workflow.agent_ticket_summary (outcome);

