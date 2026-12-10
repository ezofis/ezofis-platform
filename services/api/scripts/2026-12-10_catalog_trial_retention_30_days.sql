-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- An ended trial is now kept 30 days (Sandbox:RetentionDays), not 90.
-- Trials the expiry job already locked have the old 90-day date stored in "DeleteAfterUtc". Two forms exist:
--   - before #1057 the job counted from when it ran: lock time + 90 days (e.g. trial end Dec 9 13:26,
--     locked Dec 10 00:15, delete date Mar 10 00:15);
--   - since #1057 it counts from the trial end: trial end + 90 days.
-- This moves both to trial end + 30 days. Only a date in that 90-day window changes (from trial end + 89 days
-- up to lock time + 91 days); a date set by hand, or any other date, stays as it is. A changed date falls
-- outside the window, so a second run changes nothing.
-- A trial that ended more than 30 days ago gets a date already past: its screen then says "in 0 days".

-- Preview first:
SELECT "Id", "Name", "TrialEndsAtUtc", "LockedAtUtc", "DeleteAfterUtc" AS old_delete_after,
       "TrialEndsAtUtc" + interval '30 days' AS new_delete_after
FROM catalog."Tenants"
WHERE "LockedAtUtc" IS NOT NULL
  AND "TrialEndsAtUtc" IS NOT NULL
  AND "DeleteAfterUtc" BETWEEN "TrialEndsAtUtc" + interval '89 days'
                           AND COALESCE("LockedAtUtc", "TrialEndsAtUtc") + interval '91 days';

UPDATE catalog."Tenants"
SET "DeleteAfterUtc" = "TrialEndsAtUtc" + interval '30 days'
WHERE "LockedAtUtc" IS NOT NULL
  AND "TrialEndsAtUtc" IS NOT NULL
  AND "DeleteAfterUtc" BETWEEN "TrialEndsAtUtc" + interval '89 days'
                           AND COALESCE("LockedAtUtc", "TrialEndsAtUtc") + interval '91 days';
