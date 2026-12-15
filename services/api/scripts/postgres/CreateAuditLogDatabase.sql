-- Run INSIDE one customer's log database (e.g. log_ezofis_acme) after SET ROLE ezofis_log_owner. PostgreSQL 16.
-- Safe to run more than once. The API runs it in code (LogDatabaseCreator) right after it creates a log DB.
--
-- Layout: every big table is split twice:
--   1. by environment (app | sandbox), so Sandbox rows can be kept for less time than App rows;
--   2. by month of the row's time (created_at / started_at).
--   e.g. audit.events_app_2026_12, audit.events_sandbox_2026_12
-- The pages always query the parent table (audit.events); Postgres reads only the months asked for.
-- No DEFAULT partition on purpose: audit.ensure_partitions() keeps 3 months ready ahead, and
-- the worker calls it again if an insert ever fails with "no partition found".

CREATE SCHEMA IF NOT EXISTS audit AUTHORIZATION ezofis_log_owner;
REVOKE ALL ON SCHEMA audit FROM PUBLIC;
GRANT USAGE ON SCHEMA audit TO ezofis_log_writer, ezofis_log_reader;

-- ============================================================
-- 1. Events: one row per audit event (people, agents, system, API calls)
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.events (
    id              uuid          NOT NULL,              -- = outbox id, so a retry never doubles a row
    environment     varchar(16)   NOT NULL,              -- app | sandbox
    created_at      timestamptz   NOT NULL,              -- when it happened (not when it was copied)
    tenant_id       uuid          NOT NULL,              -- App or Sandbox tenant id
    category        varchar(64)   NOT NULL,              -- users, access, workflow, data, sign_in, agent, connector, settings, billing, system
    action          varchar(128)  NOT NULL,              -- e.g. user.role_changed, ap.invoice_matched
    title           varchar(512)  NOT NULL,              -- plain-language line shown in the list
    severity        varchar(16)   NOT NULL DEFAULT 'info',   -- info | warning | error | critical
    result          varchar(16)   NOT NULL DEFAULT 'success',-- success | failed | review | denied
    actor_type      varchar(16)   NOT NULL,              -- user | agent | system | api_key | integration
    actor_id        varchar(128)  NULL,
    actor_name      varchar(256)  NULL,                  -- copy of the name at the time
    actor_email     varchar(256)  NULL,
    target_type     varchar(64)   NULL,                  -- user, role, ticket, workflow, document, agent ...
    target_id       varchar(128)  NULL,
    target_name     varchar(512)  NULL,                  -- copy of the name at the time
    agent           varchar(128)  NULL,                  -- AP Agent, Report Agent, Quote Estimator ...
    agent_kind      varchar(16)   NULL,                  -- builtin | builder
    run_id          uuid          NULL,                  -- links to audit.agent_runs
    correlation_id  varchar(64)   NULL,                  -- request id, joins API call + trigger rows
    source          varchar(16)   NOT NULL,              -- api | trigger | record | agent
    ip_address      varchar(64)   NULL,
    http_method     varchar(10)   NULL,
    path            varchar(512)  NULL,
    status_code     integer       NULL,
    duration_ms     integer       NULL,
    changes         jsonb         NULL,                  -- [{"field":"Role","old":"Viewer","new":"Admin"}]
    context         jsonb         NULL,                  -- anything else shown in the popup
    recorded_at     timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT pk_events PRIMARY KEY (id, environment, created_at)
) PARTITION BY LIST (environment);

CREATE INDEX IF NOT EXISTS ix_events_tenant_time   ON audit.events (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_events_category_time ON audit.events (category, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_events_agent_time    ON audit.events (agent, created_at DESC) WHERE agent IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_events_actor_time    ON audit.events (actor_id, created_at DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_events_target        ON audit.events (target_type, target_id, created_at DESC) WHERE target_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_events_run           ON audit.events (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_events_time_brin     ON audit.events USING brin (created_at);

-- ============================================================
-- 2. Agent runs: one row per run (summary shown in the popup and on Monitoring)
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.agent_runs (
    run_id          uuid          NOT NULL,
    environment     varchar(16)   NOT NULL,
    started_at      timestamptz   NOT NULL,
    tenant_id       uuid          NOT NULL,
    agent           varchar(128)  NOT NULL,
    agent_kind      varchar(16)   NOT NULL,              -- builtin | builder
    agent_version   varchar(64)   NULL,
    trigger_type    varchar(32)   NULL,                  -- mailbox, upload, schedule, workflow, chat, api
    started_by      varchar(256)  NULL,                  -- person or "Mailbox ap@acme.com"
    subject_type    varchar(64)   NULL,                  -- ticket, invoice, lead, quote ...
    subject_id      varchar(128)  NULL,
    subject_name    varchar(512)  NULL,
    outcome         varchar(16)   NULL,                  -- finished | review | failed | running
    outcome_reason  text          NULL,                  -- plain language: "Price 3.3% above PO"
    finished_at     timestamptz   NULL,
    duration_ms     integer       NULL,
    steps           integer       NULL,
    model           varchar(128)  NULL,                  -- technical details (admins only)
    input_tokens    integer       NULL,
    output_tokens   integer       NULL,
    credits         numeric(12,2) NULL,
    error_code      varchar(64)   NULL,                  -- e.g. SAP_TIMEOUT
    context         jsonb         NULL,
    recorded_at     timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT pk_agent_runs PRIMARY KEY (run_id, environment, started_at)
) PARTITION BY LIST (environment);

CREATE INDEX IF NOT EXISTS ix_runs_agent_time   ON audit.agent_runs (agent, started_at DESC);
CREATE INDEX IF NOT EXISTS ix_runs_outcome_time ON audit.agent_runs (outcome, started_at DESC);
CREATE INDEX IF NOT EXISTS ix_runs_subject      ON audit.agent_runs (subject_type, subject_id) WHERE subject_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_runs_time_brin    ON audit.agent_runs USING brin (started_at);

-- ============================================================
-- 3. Agent run steps: what each step checked and the evidence
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.agent_run_steps (
    step_id         uuid          NOT NULL,
    environment     varchar(16)   NOT NULL,
    started_at      timestamptz   NOT NULL,
    run_id          uuid          NOT NULL,
    tenant_id       uuid          NOT NULL,
    agent           varchar(128)  NOT NULL,
    seq             integer       NOT NULL,              -- 1, 2, 3 ... order inside the run
    name            varchar(256)  NOT NULL,              -- "Read invoice", "Match to PO"
    status          varchar(16)   NOT NULL,              -- done | review | failed | skipped
    summary         text          NULL,                  -- plain language result
    evidence        jsonb         NULL,                  -- PO lines, scores, tolerance used ...
    duration_ms     integer       NULL,
    model           varchar(128)  NULL,
    input_tokens    integer       NULL,
    output_tokens   integer       NULL,
    error_message   text          NULL,
    recorded_at     timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT pk_agent_run_steps PRIMARY KEY (step_id, environment, started_at)
) PARTITION BY LIST (environment);

CREATE INDEX IF NOT EXISTS ix_steps_run       ON audit.agent_run_steps (run_id, seq);
CREATE INDEX IF NOT EXISTS ix_steps_time_brin ON audit.agent_run_steps USING brin (started_at);

-- ============================================================
-- 4. Monitoring totals (small, not partitioned). Hourly rows become daily after 90 days.
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.totals (
    grain           varchar(8)    NOT NULL,              -- hour | day
    bucket          timestamptz   NOT NULL,              -- start of the hour / day (UTC)
    environment     varchar(16)   NOT NULL,
    tenant_id       uuid          NOT NULL,
    agent           varchar(128)  NOT NULL DEFAULT '',   -- '' = all non-agent events
    events          integer       NOT NULL DEFAULT 0,
    agent_runs      integer       NOT NULL DEFAULT 0,
    finished        integer       NOT NULL DEFAULT 0,
    sent_for_review integer       NOT NULL DEFAULT 0,
    failed          integer       NOT NULL DEFAULT 0,
    total_ms        bigint        NOT NULL DEFAULT 0,    -- avg = total_ms / agent_runs
    slowest_ms      integer       NULL,
    credits         numeric(14,2) NOT NULL DEFAULT 0,
    input_tokens    bigint        NOT NULL DEFAULT 0,
    output_tokens   bigint        NOT NULL DEFAULT 0,
    updated_at      timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT pk_totals PRIMARY KEY (grain, bucket, environment, tenant_id, agent)
);

-- ============================================================
-- 5. Retention rules and archive record
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.retention (
    table_name      varchar(64)   NOT NULL,              -- events | agent_runs | agent_run_steps
    environment     varchar(16)   NOT NULL,
    live_months     integer       NOT NULL,              -- months kept in this database
    archive         boolean       NOT NULL,              -- true = export to Blob before drop
    archive_years   integer       NULL,                  -- how long Blob keeps it (lock period)
    CONSTRAINT pk_retention PRIMARY KEY (table_name, environment)
);

INSERT INTO audit.retention (table_name, environment, live_months, archive, archive_years) VALUES
    ('events',          'app',     12, true,  7),
    ('agent_runs',      'app',     12, true,  7),
    ('agent_run_steps', 'app',      6, true,  7),
    ('events',          'sandbox',  3, false, NULL),
    ('agent_runs',      'sandbox',  3, false, NULL),
    ('agent_run_steps', 'sandbox',  1, false, NULL)
ON CONFLICT (table_name, environment) DO NOTHING;

CREATE TABLE IF NOT EXISTS audit.archive_manifest (
    partition_name  varchar(63)   NOT NULL PRIMARY KEY,  -- e.g. events_app_2025_12
    table_name      varchar(64)   NOT NULL,
    environment     varchar(16)   NOT NULL,
    period_start    date          NOT NULL,
    period_end      date          NOT NULL,
    row_count       bigint        NULL,
    file_rows       bigint        NULL,                  -- rows read back from the Parquet file
    sha256          varchar(64)   NULL,
    blob_path       text          NULL,                  -- e.g. audit-archive/log_ezofis_acme/events/app/2025-12.parquet
    exported_at     timestamptz   NULL,
    verified_at     timestamptz   NULL,                  -- set only when file_rows = row_count
    dropped_at      timestamptz   NULL
);

-- ============================================================
-- 5b. Monitoring alerts: rules set by the customer's admins, and the alerts they fired.
--     Existing log databases: scripts/2026-12-15_audit_log_alerts.sql adds the same.
-- ============================================================
CREATE TABLE IF NOT EXISTS audit.alert_rules (
    id              uuid          NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    environment     varchar(16)   NOT NULL,              -- app | sandbox
    name            varchar(200)  NOT NULL,
    metric          varchar(32)   NOT NULL,              -- failed_runs | failure_rate | review_rate | slow_runs | credits | failed_sign_ins | system_failures
    agent           varchar(128)  NULL,                  -- null = every agent (run metrics only)
    threshold       numeric(14,2) NOT NULL,              -- fires when the value reaches it
    window_minutes  integer       NOT NULL DEFAULT 60,
    severity        varchar(16)   NOT NULL DEFAULT 'warning', -- warning | critical
    notify_emails   text[]        NOT NULL DEFAULT '{}',
    teams_webhook   text          NULL,                  -- Microsoft Teams incoming webhook (never returned by the API)
    enabled         boolean       NOT NULL DEFAULT true,
    created_by      varchar(256)  NULL,
    created_at      timestamptz   NOT NULL DEFAULT now(),
    updated_at      timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit.alerts (
    id              uuid          NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    rule_id         uuid          NULL,                  -- kept when the rule is deleted (rule_name stays)
    rule_name       varchar(200)  NOT NULL,
    environment     varchar(16)   NOT NULL,
    metric          varchar(32)   NOT NULL,
    agent           varchar(128)  NULL,
    severity        varchar(16)   NOT NULL,
    threshold       numeric(14,2) NOT NULL,
    value           numeric(14,2) NOT NULL,              -- latest value while open
    window_minutes  integer       NOT NULL,
    state           varchar(16)   NOT NULL DEFAULT 'open', -- open | acknowledged | resolved
    fired_at        timestamptz   NOT NULL DEFAULT now(),
    acknowledged_at timestamptz   NULL,
    acknowledged_by varchar(256)  NULL,
    resolved_at     timestamptz   NULL,
    notified        jsonb         NULL                   -- [{"channel":"email","to":"ops@acme.com","ok":true}]
);

CREATE INDEX IF NOT EXISTS ix_alerts_fired ON audit.alerts (environment, fired_at DESC);
-- One open (or acknowledged) alert per rule: a rule that stays over its threshold does not fire again.
CREATE UNIQUE INDEX IF NOT EXISTS ux_alerts_rule_active ON audit.alerts (rule_id)
    WHERE rule_id IS NOT NULL AND state IN ('open', 'acknowledged');

-- ============================================================
-- 6. Partition helpers (used by the nightly job; no pg_partman needed)
-- ============================================================

-- Creates the environment partitions and the monthly partitions from last month up to
-- p_months_ahead months ahead. Returns how many partitions it created.
CREATE OR REPLACE FUNCTION audit.ensure_partitions(p_months_ahead integer DEFAULT 3)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
    t       text;
    env     text;
    col     text;
    m       date;
    parent  text;
    leaf    text;
    created integer := 0;
BEGIN
    FOREACH t IN ARRAY ARRAY['events', 'agent_runs', 'agent_run_steps'] LOOP
        col := CASE t WHEN 'events' THEN 'created_at' ELSE 'started_at' END;
        FOREACH env IN ARRAY ARRAY['app', 'sandbox'] LOOP
            parent := t || '_' || env;
            IF to_regclass('audit.' || parent) IS NULL THEN
                EXECUTE format(
                    'CREATE TABLE audit.%I PARTITION OF audit.%I FOR VALUES IN (%L) PARTITION BY RANGE (%I)',
                    parent, t, env, col);
                created := created + 1;
            END IF;

            m := (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month')::date;
            WHILE m <= (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => p_months_ahead))::date LOOP
                leaf := parent || '_' || to_char(m, 'YYYY_MM');
                IF to_regclass('audit.' || leaf) IS NULL THEN
                    EXECUTE format(
                        'CREATE TABLE audit.%I PARTITION OF audit.%I FOR VALUES FROM (%L) TO (%L)',
                        leaf, parent, m::timestamptz, (m + interval '1 month')::timestamptz);
                    created := created + 1;
                END IF;
                m := (m + interval '1 month')::date;
            END LOOP;
        END LOOP;
    END LOOP;
    RETURN created;
END $$;

-- Lists the monthly partitions that are older than their live period.
-- The archive job exports the ones with archive = true, then calls audit.drop_partition().
CREATE OR REPLACE FUNCTION audit.partitions_due()
RETURNS TABLE (partition_name text, table_name text, environment text,
               period_start date, period_end date, archive boolean)
LANGUAGE sql STABLE AS $$
    WITH leaves AS (
        SELECT c.relname::text AS partition_name,
               r.table_name, r.environment, r.live_months, r.archive,
               to_date(right(c.relname, 7), 'YYYY_MM') AS period_start
        FROM audit.retention r
        JOIN pg_class p      ON p.relname = r.table_name || '_' || r.environment
        JOIN pg_namespace n  ON n.oid = p.relnamespace AND n.nspname = 'audit'
        JOIN pg_inherits i   ON i.inhparent = p.oid
        JOIN pg_class c      ON c.oid = i.inhrelid
    )
    SELECT partition_name, table_name, environment,
           period_start, (period_start + interval '1 month')::date, archive
    FROM leaves
    -- a month is due once its LAST day is older than live_months
    WHERE (period_start + interval '1 month') <= date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => live_months)
    ORDER BY period_start;
$$;

-- Detaches and drops one monthly partition. Refuses when that table/environment must be
-- archived and the archive file has not been verified yet.
CREATE OR REPLACE FUNCTION audit.drop_partition(p_partition text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    due record;
BEGIN
    SELECT * INTO due FROM audit.partitions_due() d WHERE d.partition_name = p_partition;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Partition % is not past its live period (or does not exist)', p_partition;
    END IF;

    IF due.archive AND NOT EXISTS (
        SELECT 1 FROM audit.archive_manifest m
        WHERE m.partition_name = p_partition AND m.verified_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Partition % must be archived and verified before it is dropped', p_partition;
    END IF;

    EXECUTE format('ALTER TABLE audit.%I DETACH PARTITION audit.%I',
                   due.table_name || '_' || due.environment, p_partition);
    EXECUTE format('DROP TABLE audit.%I', p_partition);

    INSERT INTO audit.archive_manifest (partition_name, table_name, environment, period_start, period_end, dropped_at)
    VALUES (p_partition, due.table_name, due.environment, due.period_start, due.period_end, now())
    ON CONFLICT (partition_name) DO UPDATE SET dropped_at = now();
END $$;

-- Turns hourly totals older than 90 days into daily totals; deletes totals older than 2 years.
CREATE OR REPLACE FUNCTION audit.rollup_totals()
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := date_trunc('day', now() - interval '90 days');
BEGIN
    INSERT INTO audit.totals (grain, bucket, environment, tenant_id, agent, events, agent_runs, finished,
                              sent_for_review, failed, total_ms, slowest_ms, credits, input_tokens, output_tokens)
    SELECT 'day', date_trunc('day', bucket), environment, tenant_id, agent,
           sum(events), sum(agent_runs), sum(finished), sum(sent_for_review), sum(failed),
           sum(total_ms), max(slowest_ms), sum(credits), sum(input_tokens), sum(output_tokens)
    FROM audit.totals
    WHERE grain = 'hour' AND bucket < cutoff
    GROUP BY date_trunc('day', bucket), environment, tenant_id, agent
    ON CONFLICT (grain, bucket, environment, tenant_id, agent) DO UPDATE SET
        events          = audit.totals.events          + EXCLUDED.events,
        agent_runs      = audit.totals.agent_runs      + EXCLUDED.agent_runs,
        finished        = audit.totals.finished        + EXCLUDED.finished,
        sent_for_review = audit.totals.sent_for_review + EXCLUDED.sent_for_review,
        failed          = audit.totals.failed          + EXCLUDED.failed,
        total_ms        = audit.totals.total_ms        + EXCLUDED.total_ms,
        slowest_ms      = greatest(audit.totals.slowest_ms, EXCLUDED.slowest_ms),
        credits         = audit.totals.credits         + EXCLUDED.credits,
        input_tokens    = audit.totals.input_tokens    + EXCLUDED.input_tokens,
        output_tokens   = audit.totals.output_tokens   + EXCLUDED.output_tokens,
        updated_at      = now();

    DELETE FROM audit.totals WHERE grain = 'hour' AND bucket < cutoff;
    DELETE FROM audit.totals WHERE bucket < now() - interval '2 years';
END $$;

-- Only the owner (nightly job) may run the maintenance functions.
REVOKE ALL ON FUNCTION audit.ensure_partitions(integer), audit.drop_partition(text),
                       audit.rollup_totals(), audit.partitions_due() FROM PUBLIC;

-- ============================================================
-- 7. Permissions: writer can only add rows; reader can only read.
-- ============================================================
REVOKE ALL ON ALL TABLES IN SCHEMA audit FROM PUBLIC;

GRANT INSERT ON audit.events, audit.agent_runs, audit.agent_run_steps TO ezofis_log_writer;
-- Key columns only, so the worker can see which rows were new (INSERT ... RETURNING) and count
-- each event once in the totals, even when a copy is retried.
GRANT SELECT (id, environment, created_at) ON audit.events TO ezofis_log_writer;
GRANT SELECT (step_id, environment, started_at) ON audit.agent_run_steps TO ezofis_log_writer;
-- Runs are added when they start and closed when they finish: the writer may update
-- only the "finish" columns, never who / what / when.
GRANT SELECT (run_id, environment, started_at, agent, finished_at),
      UPDATE (outcome, outcome_reason, finished_at, duration_ms, steps, model,
              input_tokens, output_tokens, credits, error_code, context)
      ON audit.agent_runs TO ezofis_log_writer;
-- Totals are counters, not audit records: the worker adds to them.
GRANT SELECT, INSERT, UPDATE ON audit.totals TO ezofis_log_writer;

-- Alert rules are settings the admins change on the Monitoring page; alerts are only acknowledged there
-- (the alert job, as the owner, fires and resolves them).
GRANT SELECT, INSERT, UPDATE, DELETE ON audit.alert_rules TO ezofis_log_writer;
GRANT SELECT, UPDATE (state, acknowledged_at, acknowledged_by) ON audit.alerts TO ezofis_log_writer;

GRANT SELECT ON audit.events, audit.agent_runs, audit.agent_run_steps,
               audit.totals, audit.retention, audit.archive_manifest,
               audit.alert_rules, audit.alerts TO ezofis_log_reader;

-- Create this month's partitions now (plus last month and 3 ahead).
SELECT audit.ensure_partitions(3);
