-- Workflow action signatures: record the stage and action each signature was given for,
-- so the request can show "Approval Signature" (sign, stage, action, person, date).
-- Adds stage_name / action_name to every workflow.workflow_signatures_{suffix} table.
-- Safe to run more than once. The API also adds them on first use (WorkflowActionSignaturesController).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT t.table_name
    FROM information_schema.tables t
    WHERE t.table_schema = 'workflow'
      AND t.table_name LIKE 'workflow\_signatures\_%'
  LOOP
    EXECUTE format('ALTER TABLE workflow.%I ADD COLUMN IF NOT EXISTS stage_name varchar(256) NULL', r.table_name);
    EXECUTE format('ALTER TABLE workflow.%I ADD COLUMN IF NOT EXISTS action_name varchar(256) NULL', r.table_name);
  END LOOP;
END $$;
