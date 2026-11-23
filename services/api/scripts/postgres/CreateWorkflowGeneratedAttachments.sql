-- Ticket attachments that a workflow step generated (quote PDFs, step PDFs).
-- The request attachments list marks these isOriginal (shown first in the viewer), whatever the file is called.
-- Run per tenant database. The API also creates it on first use (WorkflowGeneratedAttachmentStore).
CREATE TABLE IF NOT EXISTS workflow.workflow_generated_attachments (
    item_id uuid NOT NULL PRIMARY KEY,
    workflow_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    file_name varchar(500) NOT NULL,
    created_at_utc timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_workflow_generated_attachments_instance
    ON workflow.workflow_generated_attachments (workflow_id, instance_id);
