-- Forms of multi-form requests (workflow "More than one form"), one table per tenant database.
-- WorkflowInstanceFormStore ensures the same DDL in code on first use; this script is for running it by hand.
-- One row per connected form per request. Requests of one-form workflows have no rows.
CREATE SCHEMA IF NOT EXISTS workflow;

CREATE TABLE IF NOT EXISTS workflow.instance_forms (
    instance_id  uuid        NOT NULL,
    form_id      text        NOT NULL,
    workflow_id  uuid        NOT NULL,
    filled       boolean     NOT NULL DEFAULT false,
    form_values  jsonb       NOT NULL DEFAULT '{}'::jsonb,
    sort_order   integer     NOT NULL DEFAULT 0,
    created_by   uuid        NULL,
    updated_by   uuid        NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (instance_id, form_id)
);

CREATE INDEX IF NOT EXISTS ix_instance_forms_workflow
    ON workflow.instance_forms (workflow_id);
