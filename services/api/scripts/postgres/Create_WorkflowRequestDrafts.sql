-- Auto-saved drafts of new requests (portal "New Submission"), one table per tenant database.
-- WorkflowRequestDraftService ensures the same DDL in code on first use; this script is for running it by hand.
-- A draft belongs to one user. Saves carry the version they were based on, so an older save can't overwrite a newer one.
CREATE SCHEMA IF NOT EXISTS workflow;

CREATE TABLE IF NOT EXISTS workflow.request_drafts (
    id            uuid        PRIMARY KEY,
    user_id       uuid        NOT NULL,
    workflow_id   uuid        NOT NULL,
    portal_id     text        NULL,
    form_values   jsonb       NOT NULL DEFAULT '{}'::jsonb,
    version       integer     NOT NULL DEFAULT 1,
    status        text        NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED')),
    instance_id   uuid        NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    submitted_at  timestamptz NULL
);

CREATE INDEX IF NOT EXISTS ix_request_drafts_user_status_updated
    ON workflow.request_drafts (user_id, status, updated_at DESC);
