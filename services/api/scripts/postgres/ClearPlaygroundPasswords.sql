-- Tenant DB: clear the stored playground passwords -- Postgres
--
-- WHY: until this change, the external V6 Playground saved each user's EZOFIS password
-- (base64, not encrypted) in dbo."playgroundApiKeys"."ProtectedPassword", and the anonymous
-- /api/playground endpoints returned it. The API no longer stores or returns it, and
-- CreatePlaygroundApiKeySchema.sql clears it the first time a tenant uses the playground again.
-- This script clears it NOW for a tenant that may never use the playground again.
--
-- WHO / WHERE: a deploy approver (platform owner) runs it against EVERY tenant database,
-- nonprod first, then production. There is no cross-database loop in Postgres: run it once
-- per tenant DB (for example a psql loop over the tenant list in the catalog).
--
-- SAFE TO RE-RUN: yes. Skips databases without the table. Changes nothing else.
--
-- AFTER: every user who ever created a playground key should change their EZOFIS password,
-- because the old value may have been read through the anonymous endpoint.

-- 1. (Optional, first) who should change their password:
-- SELECT DISTINCT "Email" FROM dbo."playgroundApiKeys" WHERE "ProtectedPassword" IS NOT NULL;

-- 2. Clear them.
DO $$
DECLARE cleared integer;
BEGIN
    IF to_regclass('dbo."playgroundApiKeys"') IS NOT NULL THEN
        UPDATE dbo."playgroundApiKeys" SET "ProtectedPassword" = NULL WHERE "ProtectedPassword" IS NOT NULL;
        GET DIAGNOSTICS cleared = ROW_COUNT;
        RAISE NOTICE 'playground passwords cleared: %', cleared;
    END IF;
END $$;
