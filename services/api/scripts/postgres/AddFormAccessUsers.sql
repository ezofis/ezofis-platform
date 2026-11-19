-- Master-form access lists (run per tenant DB; idempotent).
-- wForm."superUser" = Coordinators   (edit the form, add and view entries)
-- wForm."entryUser" = Editable Users (add and view entries)
-- wForm."viewUser"  = View Only      (view entries)
-- Lists are comma-separated user ids (users."Users"."Id"). The form creator always has full access.
-- Also applied lazily by FormSchemaEnsuringMiddleware on the first /api/form request per tenant.
DO $$
BEGIN
    IF to_regclass('dbo."wForm"') IS NOT NULL THEN
        ALTER TABLE dbo."wForm" ADD COLUMN IF NOT EXISTS "viewUser" text NULL;
        IF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'dbo' AND table_name = 'wForm'
                     AND column_name = 'superUser' AND data_type <> 'text') THEN
            ALTER TABLE dbo."wForm" ALTER COLUMN "superUser" TYPE text;
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'dbo' AND table_name = 'wForm'
                     AND column_name = 'entryUser' AND data_type <> 'text') THEN
            ALTER TABLE dbo."wForm" ALTER COLUMN "entryUser" TYPE text;
        END IF;
    END IF;
END $$;
