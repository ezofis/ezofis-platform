-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- An ended trial is now kept 30 days (Sandbox:RetentionDays), not 90.
-- Trials the expiry job already locked have the old date stored in "DeleteAfterUtc" (trial end + 90 days).
-- This moves those dates to trial end + 30 days. Only dates that are exactly the old default change;
-- a date set by hand, or any other date, stays as it is.

-- Preview first:
SELECT "Id", "Name", "TrialEndsAtUtc", "DeleteAfterUtc" AS old_delete_after,
       "TrialEndsAtUtc" + interval '30 days' AS new_delete_after
FROM catalog."Tenants"
WHERE "LockedAtUtc" IS NOT NULL
  AND "TrialEndsAtUtc" IS NOT NULL
  AND "DeleteAfterUtc" = "TrialEndsAtUtc" + interval '90 days';

UPDATE catalog."Tenants"
SET "DeleteAfterUtc" = "TrialEndsAtUtc" + interval '30 days'
WHERE "LockedAtUtc" IS NOT NULL
  AND "TrialEndsAtUtc" IS NOT NULL
  AND "DeleteAfterUtc" = "TrialEndsAtUtc" + interval '90 days';
