-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- Adds trial / paid / expired tracking + owner name to catalog."Tenants" (Brevo trial nurture).

ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "OwnerFirstName" varchar(128) NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "OwnerLastName" varchar(128) NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "SubscriptionStatus" varchar(16) NOT NULL DEFAULT 'trial';
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "TrialEndsAtUtc" timestamp with time zone NULL;
ALTER TABLE catalog."Tenants" ADD COLUMN IF NOT EXISTS "UpgradedAtUtc" timestamp with time zone NULL;

CREATE INDEX IF NOT EXISTS "IX_Tenants_SubscriptionStatus_TrialEndsAtUtc"
    ON catalog."Tenants" ("SubscriptionStatus", "TrialEndsAtUtc");

-- Existing tenants: give them a trial end 7 days after signup so the expiry job has a date.
-- (Already-paying tenants must be set to 'paid' by hand or via POST api/admin/tenants/{id}/mark-paid.)
UPDATE catalog."Tenants"
SET "TrialEndsAtUtc" = "CreatedAtUtc" + interval '7 days'
WHERE "TrialEndsAtUtc" IS NULL;
