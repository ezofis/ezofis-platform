namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>Same DDL as scripts/postgres/Create_DataTables.sql; idempotent.</summary>
public static class DataTableSchemaSql
{
    /// <summary>Gives one table its own storage (a partition), moving rows it already has out of the shared default part.</summary>
    public static string EnsureStorage(Guid tableId) => $"""
        DO $part$
        BEGIN
            IF to_regclass('workflow.data_table_rows_{tableId:N}') IS NOT NULL THEN
                RETURN;
            END IF;
            PERFORM set_config('lock_timeout', '10s', true);
            PERFORM pg_advisory_xact_lock(hashtext('workflow.data_table_rows'));
            IF to_regclass('workflow.data_table_rows_{tableId:N}') IS NOT NULL THEN
                RETURN;
            END IF;
            -- Built apart and then attached: attaching, unlike PARTITION OF, does not stop people reading other tables.
            CREATE TABLE workflow.data_table_rows_{tableId:N}
                (LIKE workflow.data_table_rows INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES);
            LOCK TABLE workflow.data_table_rows_default IN ACCESS EXCLUSIVE MODE;
            WITH moved AS (DELETE FROM workflow.data_table_rows_default WHERE table_id = '{tableId}' RETURNING *)
            INSERT INTO workflow.data_table_rows_{tableId:N} SELECT * FROM moved;
            ALTER TABLE workflow.data_table_rows
                ATTACH PARTITION workflow.data_table_rows_{tableId:N} FOR VALUES IN ('{tableId}');
        END $part$;
        """;

    public const string Ensure = """
        -- One at a time, from the first statement on. Run together (several requests on a tenant's first visit), two runs would
        -- each lock data_tables, then wait for each other further down, and PostgreSQL would fail one of them (deadlock).
        SELECT pg_advisory_xact_lock(hashtext('workflow.data_table_rows'));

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

        -- Rows: data_table_rows is split by table (PostgreSQL partitions), so each table's rows are stored apart in
        -- data_table_rows_<table id>. Rows of a table that has no part of its own yet go to data_table_rows_default.
        -- A database still on the single shared table is moved here once, in one go: its rows are copied and counted, and the
        -- shared table is kept as data_table_rows_old.
        DO $rows$
        DECLARE
            kind "char";
            tbl record;
            had bigint := 0;
            has bigint := 0;
        BEGIN
            PERFORM pg_advisory_xact_lock(hashtext('workflow.data_table_rows'));
            SELECT c.relkind INTO kind FROM pg_class c WHERE c.oid = to_regclass('workflow.data_table_rows');
            IF kind = 'p' THEN
                RETURN;
            END IF;

            IF kind = 'r' THEN
                PERFORM set_config('lock_timeout', '30s', true);
                LOCK TABLE workflow.data_table_rows IN ACCESS EXCLUSIVE MODE;
                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'workflow' AND table_name = 'data_table_rows' AND column_name = 'source_data') THEN
                    ALTER TABLE workflow.data_table_rows ADD COLUMN source_data jsonb NULL;
                    -- Rows already in synced tables all came from their source.
                    UPDATE workflow.data_table_rows r SET source_data = r.data
                    FROM workflow.data_tables t
                    WHERE t.id = r.table_id AND t.source_type <> 'MANUAL';
                END IF;
                ALTER TABLE workflow.data_table_rows RENAME TO data_table_rows_old;
                ALTER INDEX IF EXISTS workflow.pk_data_table_rows RENAME TO pk_data_table_rows_old;
                ALTER INDEX IF EXISTS workflow.ix_data_table_rows_table RENAME TO ix_data_table_rows_old_table;
            END IF;

            CREATE SEQUENCE IF NOT EXISTS workflow.data_table_rows_seq;

            -- source_data: a row's values as last read from the source (NULL for rows people added).
            -- Syncs replace or update only these rows, so rows people add or edit stay.
            -- row_no: the order rows were added in (an imported file's rows keep the file's order).
            CREATE TABLE workflow.data_table_rows (
                id uuid NOT NULL,
                table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
                external_id varchar(200) NULL,
                data jsonb NOT NULL DEFAULT '{}'::jsonb,
                created_by uuid NULL,
                created_at_utc timestamptz NOT NULL DEFAULT now(),
                modified_by uuid NULL,
                modified_at_utc timestamptz NOT NULL DEFAULT now(),
                source_data jsonb NULL,
                row_no bigint NOT NULL DEFAULT nextval('workflow.data_table_rows_seq'),
                CONSTRAINT pk_data_table_rows PRIMARY KEY (table_id, id)
            ) PARTITION BY LIST (table_id);
            CREATE INDEX ix_data_table_rows_table ON workflow.data_table_rows (table_id, row_no);
            CREATE INDEX ix_data_table_rows_external ON workflow.data_table_rows (table_id, external_id) WHERE external_id IS NOT NULL;
            CREATE INDEX ix_data_table_rows_source ON workflow.data_table_rows USING hash (source_data)
                WHERE external_id IS NULL AND source_data IS NOT NULL;
            CREATE TABLE workflow.data_table_rows_default PARTITION OF workflow.data_table_rows DEFAULT;

            IF kind = 'r' THEN
                FOR tbl IN SELECT id FROM workflow.data_tables LOOP
                    EXECUTE format('CREATE TABLE workflow.%I PARTITION OF workflow.data_table_rows FOR VALUES IN (%L)',
                        'data_table_rows_' || replace(tbl.id::text, '-', ''), tbl.id);
                END LOOP;

                INSERT INTO workflow.data_table_rows
                    (id, table_id, external_id, data, created_by, created_at_utc, modified_by, modified_at_utc, source_data)
                SELECT id, table_id, external_id, data, created_by, created_at_utc, modified_by, modified_at_utc, source_data
                FROM workflow.data_table_rows_old
                ORDER BY created_at_utc, id;

                SELECT COUNT(*) INTO had FROM workflow.data_table_rows_old;
                SELECT COUNT(*) INTO has FROM workflow.data_table_rows;
                IF had <> has THEN
                    RAISE EXCEPTION 'Moving data table rows: % rows before, % after.', had, has;
                END IF;
                ANALYZE workflow.data_table_rows;
            END IF;
        END $rows$;

        -- Who last changed a row: an agent, or the channel (MCP) a person used. The change log below keeps the history.
        DO $who$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_schema = 'workflow' AND table_name = 'data_table_rows' AND column_name = 'modified_via') THEN
                ALTER TABLE workflow.data_table_rows
                    ADD COLUMN modified_agent varchar(80) NULL,
                    ADD COLUMN modified_via varchar(160) NULL;
            END IF;
        END $who$;

        -- Every change to a table's rows: who (person, agent or the system), how (web or MCP), and the old and new values.
        -- Imports and syncs are one entry each, with the number of rows.
        CREATE TABLE IF NOT EXISTS workflow.data_table_changes (
            id uuid NOT NULL CONSTRAINT pk_data_table_changes PRIMARY KEY,
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            row_id uuid NULL,
            at_utc timestamptz NOT NULL DEFAULT now(),
            action varchar(8) NOT NULL,
            user_id uuid NULL,
            agent varchar(80) NULL,
            run_id varchar(80) NULL,
            via varchar(160) NULL,
            old_data jsonb NULL,
            new_data jsonb NULL,
            row_count integer NULL,
            note text NULL
        );
        CREATE INDEX IF NOT EXISTS ix_data_table_changes_table ON workflow.data_table_changes (table_id, at_utc DESC);
        CREATE INDEX IF NOT EXISTS ix_data_table_changes_row ON workflow.data_table_changes (table_id, row_id, at_utc DESC) WHERE row_id IS NOT NULL;

        -- The last import or sync of a table: how far it got and whether it finished.
        CREATE TABLE IF NOT EXISTS workflow.data_table_jobs (
            table_id uuid NOT NULL CONSTRAINT pk_data_table_jobs PRIMARY KEY REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            job_id uuid NOT NULL,
            kind varchar(16) NOT NULL,
            status varchar(16) NOT NULL,
            rows_done integer NOT NULL DEFAULT 0,
            rows_skipped integer NOT NULL DEFAULT 0,
            error text NULL,
            started_by uuid NULL,
            started_at_utc timestamptz NOT NULL DEFAULT now(),
            updated_at_utc timestamptz NOT NULL DEFAULT now()
        );

        -- Agents allowed to add and update a table's rows, and every change they asked for (saved or not).
        CREATE TABLE IF NOT EXISTS workflow.data_table_agent_writers (
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            agent varchar(80) NOT NULL,
            allowed_by uuid NULL,
            allowed_at_utc timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT pk_data_table_agent_writers PRIMARY KEY (table_id, agent)
        );

        CREATE TABLE IF NOT EXISTS workflow.data_table_agent_changes (
            id uuid NOT NULL CONSTRAINT pk_data_table_agent_changes PRIMARY KEY,
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            row_id uuid NULL,
            agent varchar(80) NOT NULL,
            run_id varchar(80) NOT NULL,
            seq integer NOT NULL,
            action varchar(8) NOT NULL,
            old_data jsonb NULL,
            new_data jsonb NULL,
            applied boolean NOT NULL,
            reason text NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_data_table_agent_changes_run ON workflow.data_table_agent_changes (table_id, run_id, seq);

        -- Forms with fields that read a table, and the columns they use. Written each time a form is saved.
        CREATE TABLE IF NOT EXISTS workflow.data_table_form_links (
            table_id uuid NOT NULL,
            form_id varchar(64) NOT NULL,
            columns text[] NOT NULL DEFAULT '{}',
            CONSTRAINT pk_data_table_form_links PRIMARY KEY (table_id, form_id)
        );
        CREATE INDEX IF NOT EXISTS ix_data_table_form_links_form ON workflow.data_table_form_links (form_id);
        """;
}
