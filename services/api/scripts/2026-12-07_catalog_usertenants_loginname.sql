-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- Sign-in by username: the username (users."Users"."LoginName") an admin gives a tenant user is kept on the user's
-- catalog membership, so the sign-in page can find the user's organizations from it.
-- After this runs, the API copies existing usernames from each tenant DB on its next start
-- (UserTenantLoginNameBackfillService); new and edited users are kept in step as they are saved.

ALTER TABLE catalog."UserTenants" ADD COLUMN IF NOT EXISTS "LoginName" varchar(256) NULL;

CREATE INDEX IF NOT EXISTS "IX_UserTenants_LoginName_lower"
    ON catalog."UserTenants" (lower("LoginName"))
    WHERE "LoginName" IS NOT NULL;
