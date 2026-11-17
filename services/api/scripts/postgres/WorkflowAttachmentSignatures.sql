-- Tenant DB: who signed which workflow attachment, at which step (Document e-Sign step option).
-- The API also creates this table on first use (WorkflowAttachmentEditService.EnsureSignatureTableAsync);
-- run this script to create it ahead of time on existing tenants.
CREATE TABLE IF NOT EXISTS workflow.workflow_attachment_signatures (
    id uuid PRIMARY KEY,
    workflow_id uuid NOT NULL,
    instance_id uuid NOT NULL,
    activity_id varchar(255) NOT NULL,
    user_id uuid NOT NULL,
    attachment_id uuid NOT NULL,   -- the signed version's attachment row
    item_id uuid NOT NULL,         -- the signed PDF's repository item
    signed_at_utc timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_workflow_attachment_signatures_instance
    ON workflow.workflow_attachment_signatures (instance_id, activity_id, user_id);
