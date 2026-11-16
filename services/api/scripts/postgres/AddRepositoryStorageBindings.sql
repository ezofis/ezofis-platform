-- Multi-provider repository storage: storage bindings -- Postgres, TENANT database (run on each ezofis_Tenant_<id>).
-- Idempotent: safe to run more than once.
--
-- What it does
--   1. repository."StorageProviders" becomes a list of storage *bindings*: provider code + the cloud connector
--      (dbo."connector"."Id") + an optional root folder. EZOFIS keeps one row with no connector.
--   2. The old unique (TenantId, Code) is replaced, so a tenant can have several OneDrive / Drive / GCP bindings.
--   3. ONE_DRIVE codes (from the folder wizard) are normalised to ONEDRIVE, the code the API uses.
--   4. Every per-folder items / stage table gets storage_object_id (provider file id; null for EZOFIS blob).
--
-- Nothing here changes EZOFIS blob behaviour: existing folders and files keep their StorageProviderId and paths.
-- The API (phase 0) does not read these columns yet; they are needed before the GCP / OneDrive / Drive phases.

BEGIN;

ALTER TABLE repository."StorageProviders" ADD COLUMN IF NOT EXISTS "ConnectorId" uuid NULL;
ALTER TABLE repository."StorageProviders" ADD COLUMN IF NOT EXISTS "RootPath" varchar(1024) NULL;

ALTER TABLE repository."StorageProviders" DROP CONSTRAINT IF EXISTS "UQ_StorageProviders_TenantId_Code";
CREATE UNIQUE INDEX IF NOT EXISTS "UX_StorageProviders_Binding"
    ON repository."StorageProviders" (
        "TenantId",
        "Code",
        COALESCE("ConnectorId", '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE("RootPath", ''))
    WHERE "IsDeleted" = false;

UPDATE repository."StorageProviders"
SET "Code" = 'ONEDRIVE', "ModifiedAtUtc" = now()
WHERE UPPER("Code") IN ('ONE_DRIVE', 'ONE-DRIVE')
  AND NOT EXISTS (
      SELECT 1 FROM repository."StorageProviders" o
      WHERE o."TenantId" = repository."StorageProviders"."TenantId"
        AND o."Code" = 'ONEDRIVE' AND o."IsDeleted" = false AND o."ConnectorId" IS NULL);

DO $$
DECLARE
    t record;
BEGIN
    FOR t IN
        SELECT "ItemsTableName" AS name FROM repository."Repositories"
        UNION
        SELECT "StageTableName" FROM repository."Repositories"
    LOOP
        IF to_regclass(format('repository.%I', t.name)) IS NOT NULL THEN
            EXECUTE format(
                'ALTER TABLE repository.%I ADD COLUMN IF NOT EXISTS storage_object_id varchar(512) NULL',
                t.name);
        END IF;
    END LOOP;
END $$;

COMMIT;

-- Read-only check, before or after: folders whose StorageProviderId is not a provider row of the tenant.
-- Expected: no rows (the foreign key should prevent it). Send any rows back; they need a hand fix.
--
-- SELECT r."Id", r."Name", r."StorageProviderId"
-- FROM repository."Repositories" r
-- LEFT JOIN repository."StorageProviders" sp ON sp."Id" = r."StorageProviderId"
-- WHERE r."IsDeleted" = false AND sp."Id" IS NULL;
