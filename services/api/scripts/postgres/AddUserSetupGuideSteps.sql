-- Setup guide progress per user (tenant DB). Comma-separated step ids, e.g. 'account,workflow'.
-- Returned in /api/usersession as setupGuideSteps; saved by POST /api/users/setup-guide/steps.
-- The API also adds this column on first use (UsersSchemaEnsurer.EnsureExtendedUserColumnsSql).
ALTER TABLE IF EXISTS users."Users" ADD COLUMN IF NOT EXISTS "SetupGuideSteps" varchar(512) NULL;
