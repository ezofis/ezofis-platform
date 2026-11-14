-- Adds the folder-retention lifecycle columns to every per-folder items table (repository.items_xxxxxxxx).
-- MANUAL / ops use only. The API adds the same columns lazily, one folder at a time, the first time
-- retention touches that folder (RetentionSchema.EnsureItemColumnsAsync). Idempotent.
-- Each ALTER is metadata-only (NULL or constant default) but takes a short ACCESS EXCLUSIVE lock.

DO $$
DECLARE
    tbl record;
BEGIN
    FOR tbl IN
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'repository' AND table_name ~ '^items_[0-9a-f]{8}$'
    LOOP
        EXECUTE format('ALTER TABLE repository.%I
            ADD COLUMN IF NOT EXISTS archived_at_utc timestamptz NULL,
            ADD COLUMN IF NOT EXISTS deleted_at_utc timestamptz NULL,
            ADD COLUMN IF NOT EXISTS purge_after_utc timestamptz NULL,
            ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS retention_exempt boolean NOT NULL DEFAULT false', tbl.table_name);
    END LOOP;
END $$;
