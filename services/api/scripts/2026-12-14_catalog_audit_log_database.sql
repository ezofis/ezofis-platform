-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL 16. Safe to run more than once.
-- Audit & Logs Phase 1: one log database per customer, shared by its App and Sandbox.
--
-- catalog."Tenants"."LogConnectionString" points at the customer's log database.
-- The App row and its paired Sandbox row (PairedTenantId) hold the SAME value.
-- NULL = no log database yet; the API keeps writing to activitylog."EventLogs" in the
-- tenant DB until the backfill job (step 7 in the build plan) creates one.

ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "LogConnectionString" text NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "LogDatabaseName"     varchar(63) NULL;

CREATE INDEX IF NOT EXISTS "IX_Tenants_LogDatabaseName"
    ON catalog."Tenants" ("LogDatabaseName")
    WHERE "LogDatabaseName" IS NOT NULL;

-- Ezofis-wide monitoring (staff dashboard): hourly totals per tenant, no names or personal data.
-- Filled by the log worker from each log DB's audit.hourly_totals.
CREATE TABLE IF NOT EXISTS catalog."TenantLogHourlyTotals" (
    "TenantId"        uuid         NOT NULL,
    "Environment"     varchar(16)  NOT NULL,          -- live | sandbox
    "HourUtc"         timestamptz  NOT NULL,          -- truncated to the hour
    "Agent"           varchar(128) NOT NULL DEFAULT '', -- '' = not an agent event
    "Events"          integer      NOT NULL DEFAULT 0,
    "AgentRuns"       integer      NOT NULL DEFAULT 0,
    "Finished"        integer      NOT NULL DEFAULT 0,
    "SentForReview"   integer      NOT NULL DEFAULT 0,
    "Failed"          integer      NOT NULL DEFAULT 0,
    "SlowestMs"       integer      NULL,
    "AvgMs"           integer      NULL,
    "Credits"         numeric(14,2) NOT NULL DEFAULT 0,
    "UpdatedAtUtc"    timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT "PK_TenantLogHourlyTotals" PRIMARY KEY ("TenantId", "Environment", "HourUtc", "Agent")
);

CREATE INDEX IF NOT EXISTS "IX_TenantLogHourlyTotals_HourUtc"
    ON catalog."TenantLogHourlyTotals" ("HourUtc" DESC);
