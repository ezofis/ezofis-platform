-- One admin role per organization: the catalog side of MergeTenantAdminIntoAdmin.sql.
-- Run once on the catalog database after the per-tenant script has run on every tenant database:
--
--   psql -v ON_ERROR_STOP=1 -d <catalog db> -f MergeTenantAdminIntoAdmin.catalog.sql
--
-- Safe to run again.

BEGIN;

UPDATE catalog."UserTenants"
   SET "Role" = 'Admin'
 WHERE "Role" IN ('TenantAdmin', 'Tenant Admin');

-- Check: expect 0.
SELECT count(*) AS "StillTenantAdmin"
  FROM catalog."UserTenants"
 WHERE "Role" IN ('TenantAdmin', 'Tenant Admin');

COMMIT;
