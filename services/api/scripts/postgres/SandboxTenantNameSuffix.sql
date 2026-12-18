-- One-time, run on the CATALOG database (ezofis_catalog_new).
-- Since this change a sandbox tenant is named after its App with "-SB" added ("ezofis" / "ezofis-SB").
-- This renames the sandboxes created before it. Safe to run again: names already ending in -SB are skipped.

-- 1) Preview what will change.
SELECT "Id", "Name" AS "OldName", rtrim("Name") || '-SB' AS "NewName", "PairedTenantId"
FROM catalog."Tenants"
WHERE "Environment" = 'sandbox'
  AND upper(rtrim("Name")) NOT LIKE '%-SB'
ORDER BY "CreatedAtUtc";

-- 2) Rename.
BEGIN;

UPDATE catalog."Tenants"
SET "Name" = rtrim("Name") || '-SB',
    "ModifiedAtUtc" = now() AT TIME ZONE 'utc'
WHERE "Environment" = 'sandbox'
  AND upper(rtrim("Name")) NOT LIKE '%-SB';

COMMIT;
