-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- Needs 2026-11-23_catalog_tenant_sandbox.sql first.
--
-- 1. catalog."PendingSignups": "Create account" saves only these details. The App (and Sandbox) databases are
--    created at "Activate workspace". Signing in before that resumes the sign-up at Personalize.
-- 2. catalog."Tenants"."AppOpenedAtUtc": while it is null and the App has a sandbox, sign-in opens the sandbox.

CREATE TABLE IF NOT EXISTS catalog."PendingSignups" (
    "Id"            uuid                     NOT NULL PRIMARY KEY,
    "Email"         varchar(256)             NOT NULL,
    "FirstName"     varchar(128)             NULL,
    "LastName"      varchar(128)             NULL,
    "Organisation"  varchar(256)             NULL,
    "LoginType"     varchar(32)              NOT NULL DEFAULT 'EZOFIS',
    "PasswordHash"  text                     NULL,
    "CreatedAtUtc"  timestamp with time zone NOT NULL,
    "ModifiedAtUtc" timestamp with time zone NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "IX_PendingSignups_Email" ON catalog."PendingSignups" ("Email");
-- Onboarding progress ({"step": 6, "answers": {...}}): signing in again after Personalize opens Activate.
ALTER TABLE catalog."PendingSignups" ADD COLUMN IF NOT EXISTS "ProgressJson" jsonb NULL;

-- Added once. Every App that exists at that moment has been opened already, so sign-in keeps opening the App for
-- them. A rerun changes nothing (a new App activated with Sandbox on keeps its null).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'catalog' AND table_name = 'Tenants' AND column_name = 'AppOpenedAtUtc'
    ) THEN
        ALTER TABLE catalog."Tenants" ADD COLUMN "AppOpenedAtUtc" timestamp with time zone NULL;
        UPDATE catalog."Tenants" SET "AppOpenedAtUtc" = COALESCE("ModifiedAtUtc", "CreatedAtUtc")
        WHERE "Environment" = 'live';
    END IF;
END $$;
