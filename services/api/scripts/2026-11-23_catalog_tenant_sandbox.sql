-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- Needs 2026-11-20_catalog_tenant_subscription.sql first (SubscriptionStatus, TrialEndsAtUtc).
-- Sandbox / Live pairing + 7-day trial reminders, lock and go-live request on catalog."Tenants",
-- plus catalog."TenantJobs" for go-live / push progress (used from Phase 5).

ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "Environment" varchar(16) NOT NULL DEFAULT 'live';
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "PairedTenantId" uuid NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "GoLiveRequestedAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "GoLiveRequestJson" jsonb NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "GoLiveAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "ReminderFirstSentAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "ReminderFinalSentAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "LockedAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "TrialExtendedAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "DeleteAfterUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "SchemaVersion" varchar(64) NULL;

CREATE INDEX IF NOT EXISTS "IX_Tenants_PairedTenantId" ON catalog."Tenants" ("PairedTenantId");

-- Existing tenants stay 'live' (the default). Tenants still on a trial are the sandbox of a future live:
UPDATE catalog."Tenants" SET "Environment" = 'sandbox'
WHERE "SubscriptionStatus" IN ('trial', 'expired') AND "PairedTenantId" IS NULL AND "Environment" = 'live'
  AND "CreatedAtUtc" >= timestamp with time zone '2026-11-23 00:00:00+00';   -- only new signups; widen by hand if wanted

CREATE TABLE IF NOT EXISTS catalog."TenantJobs" (
    "Id"             uuid PRIMARY KEY,
    "TenantId"       uuid NOT NULL,
    "Kind"           varchar(32) NOT NULL,              -- golive | push
    "Status"         varchar(16) NOT NULL DEFAULT 'queued', -- queued | running | done | failed
    "Step"           varchar(128) NULL,
    "Progress"       int NOT NULL DEFAULT 0,
    "PayloadJson"    jsonb NULL,
    "Error"          text NULL,
    "RequestedBy"    varchar(256) NULL,
    "CreatedAtUtc"   timestamp with time zone NOT NULL DEFAULT now(),
    "StartedAtUtc"   timestamp with time zone NULL,
    "FinishedAtUtc"  timestamp with time zone NULL
);
CREATE INDEX IF NOT EXISTS "IX_TenantJobs_TenantId_CreatedAtUtc" ON catalog."TenantJobs" ("TenantId", "CreatedAtUtc" DESC);
CREATE INDEX IF NOT EXISTS "IX_TenantJobs_Status" ON catalog."TenantJobs" ("Status");
