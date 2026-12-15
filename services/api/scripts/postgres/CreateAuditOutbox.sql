-- Run in EVERY tenant database (App and Sandbox). PostgreSQL 16. Safe to run more than once.
-- Applied in code (ActivityLogSchemaService.ApplyAuditOutboxSchemaAsync): new tenants get it at signup,
-- existing tenants on their first API request. Run by hand only to test.
--
-- activitylog."AuditOutbox": rows waiting to be copied to the customer's log database. The API,
-- the agents service and the audit triggers only ever write here.

CREATE SCHEMA IF NOT EXISTS activitylog;

CREATE TABLE IF NOT EXISTS activitylog."AuditOutbox" (
    "Seq"           bigint       GENERATED ALWAYS AS IDENTITY,
    "Id"            uuid         NOT NULL DEFAULT gen_random_uuid(),  -- becomes audit.events.id
    "Kind"          varchar(16)  NOT NULL,             -- event | run_start | run_end | step
    "CreatedAtUtc"  timestamptz  NOT NULL DEFAULT clock_timestamp(),
    "Payload"       jsonb        NOT NULL,
    "ShippedAtUtc"  timestamptz  NULL,
    "Attempts"      integer      NOT NULL DEFAULT 0,
    "LastError"     text         NULL,
    CONSTRAINT "PK_AuditOutbox" PRIMARY KEY ("Seq")
);

-- The worker reads the oldest unshipped rows first.
CREATE INDEX IF NOT EXISTS "IX_AuditOutbox_Pending"
    ON activitylog."AuditOutbox" ("Seq") WHERE "ShippedAtUtc" IS NULL;
-- Shipped rows are deleted after 7 days by the worker.
CREATE INDEX IF NOT EXISTS "IX_AuditOutbox_Shipped"
    ON activitylog."AuditOutbox" ("ShippedAtUtc") WHERE "ShippedAtUtc" IS NOT NULL;
