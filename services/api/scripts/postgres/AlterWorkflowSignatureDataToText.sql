-- Workflow action signatures (connection "Signature" switch) store a drawn PNG as base64,
-- which does not fit the original varchar(4000). Widens signature_data on every
-- workflow.workflow_signatures_{suffix} table. Safe to run more than once.
-- The API also widens a table on first use (WorkflowActionSignaturesController).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    WHERE c.table_schema = 'workflow'
      AND c.table_name LIKE 'workflow\_signatures\_%'
      AND c.column_name = 'signature_data'
      AND c.data_type <> 'text'
  LOOP
    EXECUTE format('ALTER TABLE workflow.%I ALTER COLUMN signature_data TYPE text', r.table_name);
  END LOOP;
END $$;
