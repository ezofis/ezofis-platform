-- The catalog side of RenameTenantUserToBusinessUser.sql: existing accounts keep "TenantUser" here until this runs.
-- Run once on the catalog database after the API that knows "Business User" is deployed:
--
--   psql -v ON_ERROR_STOP=1 -d <catalog db> -f RenameTenantUserToBusinessUser.catalog.sql
--
-- Safe to run again.

BEGIN;

UPDATE catalog."UserTenants"
   SET "Role" = 'Business User'
 WHERE "Role" IN ('TenantUser', 'Tenant User');

-- Check: expect 0.
SELECT count(*) AS "StillTenantUser"
  FROM catalog."UserTenants"
 WHERE "Role" IN ('TenantUser', 'Tenant User');

COMMIT;
