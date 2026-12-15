-- Monitoring alerts (Dashboard › Monitoring › Alerts): alert rules and the alerts they fired.
--
-- Run on EACH existing customer log database (the log_* databases), as the admin login that
-- 2026-12-14_audit_log_roles.sql made a member of ezofis_log_owner. Safe to run again.
-- Log databases created from now on get these tables from scripts/postgres/CreateAuditLogDatabase.sql.
--
--   psql "host=... dbname=log_xxx user=<admin> sslmode=require" -f 2026-12-15_audit_log_alerts.sql
--
-- Until it has run on a log database, that customer's Alerts tab says so and the alert job skips it.

BEGIN;
SET LOCAL ROLE ezofis_log_owner;

CREATE TABLE IF NOT EXISTS audit.alert_rules (
    id              uuid          NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    environment     varchar(16)   NOT NULL,
    name            varchar(200)  NOT NULL,
    metric          varchar(32)   NOT NULL,
    agent           varchar(128)  NULL,
    threshold       numeric(14,2) NOT NULL,
    window_minutes  integer       NOT NULL DEFAULT 60,
    severity        varchar(16)   NOT NULL DEFAULT 'warning',
    notify_emails   text[]        NOT NULL DEFAULT '{}',
    teams_webhook   text          NULL,
    enabled         boolean       NOT NULL DEFAULT true,
    created_by      varchar(256)  NULL,
    created_at      timestamptz   NOT NULL DEFAULT now(),
    updated_at      timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit.alerts (
    id              uuid          NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    rule_id         uuid          NULL,
    rule_name       varchar(200)  NOT NULL,
    environment     varchar(16)   NOT NULL,
    metric          varchar(32)   NOT NULL,
    agent           varchar(128)  NULL,
    severity        varchar(16)   NOT NULL,
    threshold       numeric(14,2) NOT NULL,
    value           numeric(14,2) NOT NULL,
    window_minutes  integer       NOT NULL,
    state           varchar(16)   NOT NULL DEFAULT 'open',
    fired_at        timestamptz   NOT NULL DEFAULT now(),
    acknowledged_at timestamptz   NULL,
    acknowledged_by varchar(256)  NULL,
    resolved_at     timestamptz   NULL,
    notified        jsonb         NULL
);

CREATE INDEX IF NOT EXISTS ix_alerts_fired ON audit.alerts (environment, fired_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ux_alerts_rule_active ON audit.alerts (rule_id)
    WHERE rule_id IS NOT NULL AND state IN ('open', 'acknowledged');

REVOKE ALL ON audit.alert_rules, audit.alerts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit.alert_rules TO ezofis_log_writer;
GRANT SELECT, UPDATE (state, acknowledged_at, acknowledged_by) ON audit.alerts TO ezofis_log_writer;
GRANT SELECT ON audit.alert_rules, audit.alerts TO ezofis_log_reader;

COMMIT;
