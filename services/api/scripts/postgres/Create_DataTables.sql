-- Data tables (Settings → Tables). Same DDL as DataTableSchemaSql.Ensure, which the API also runs per tenant on first use.
CREATE SCHEMA IF NOT EXISTS workflow;

CREATE TABLE IF NOT EXISTS workflow.data_tables (
    id uuid NOT NULL CONSTRAINT pk_data_tables PRIMARY KEY,
    tenant_id uuid NOT NULL,
    name varchar(200) NOT NULL,
    description text NULL,
    columns_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    source_type varchar(32) NOT NULL DEFAULT 'MANUAL',
    source_config_json jsonb NULL,
    sync_interval_minutes integer NOT NULL DEFAULT 0,
    last_synced_at_utc timestamptz NULL,
    last_sync_error text NULL,
    row_count integer NOT NULL DEFAULT 0,
    created_by uuid NULL,
    created_at_utc timestamptz NOT NULL DEFAULT now(),
    modified_by uuid NULL,
    modified_at_utc timestamptz NOT NULL DEFAULT now(),
    is_deleted boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS ix_data_tables_tenant ON workflow.data_tables (tenant_id, is_deleted);

CREATE TABLE IF NOT EXISTS workflow.data_table_access (
    table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
    principal_type varchar(16) NOT NULL,
    principal_id uuid NOT NULL,
    can_view boolean NOT NULL DEFAULT true,
    can_add boolean NOT NULL DEFAULT false,
    can_edit boolean NOT NULL DEFAULT false,
    can_delete boolean NOT NULL DEFAULT false,
    CONSTRAINT pk_data_table_access PRIMARY KEY (table_id, principal_type, principal_id)
);

CREATE TABLE IF NOT EXISTS workflow.data_table_rows (
    id uuid NOT NULL CONSTRAINT pk_data_table_rows PRIMARY KEY,
    table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
    external_id varchar(200) NULL,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_by uuid NULL,
    created_at_utc timestamptz NOT NULL DEFAULT now(),
    modified_by uuid NULL,
    modified_at_utc timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_data_table_rows_table ON workflow.data_table_rows (table_id, created_at_utc DESC);

-- source_data: a row's values as last read from the source (NULL for rows people added).
-- Syncs replace or update only these rows, so rows people add or edit stay.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'workflow' AND table_name = 'data_table_rows' AND column_name = 'source_data') THEN
        ALTER TABLE workflow.data_table_rows ADD COLUMN source_data jsonb NULL;
        -- Rows already in synced tables all came from their source.
        UPDATE workflow.data_table_rows r SET source_data = r.data
        FROM workflow.data_tables t
        WHERE t.id = r.table_id AND t.source_type <> 'MANUAL';
    END IF;
END $$;

