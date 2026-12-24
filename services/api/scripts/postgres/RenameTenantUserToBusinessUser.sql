-- Renames the builtin role "TenantUser" to "Business User" in one tenant database.
--
-- The API does this itself on a tenant's first request (BuiltinRoleProvisioning.RenameTenantUserRoleSql, the same
-- statements), so this is only for tenant databases you want renamed before anyone signs in. Then run
-- RenameTenantUserToBusinessUser.catalog.sql once on the catalog database. Safe to run again.
--
--   psql -v ON_ERROR_STOP=1 -d <tenant db> -f RenameTenantUserToBusinessUser.sql

BEGIN;

DO $$
DECLARE
    v_tbl text;
BEGIN
    -- A deleted role that still holds the new name is moved aside, or the users would end up in a deleted role.
    UPDATE users."Roles" d SET "Name" = 'Business User (deleted ' || left(d."Id"::text, 8) || ')'
     WHERE d."Name" = 'Business User' AND d."IsDeleted"
       AND EXISTS (SELECT 1 FROM users."Roles" o
                    WHERE o."TenantId" = d."TenantId" AND o."Name" = 'TenantUser' AND NOT o."IsDeleted");

    UPDATE users."Roles" r SET "Name" = 'Business User', "Description" = 'Standard business user.'
     WHERE r."Name" = 'TenantUser'
       AND NOT EXISTS (SELECT 1 FROM users."Roles" x WHERE x."TenantId" = r."TenantId" AND x."Name" = 'Business User');

    -- Both exist (an older server created TenantUser again): move its members, then hide it.
    INSERT INTO users."UserRoles" ("RoleId", "UserId", "TenantId")
    SELECT n."Id", ur."UserId", n."TenantId"
      FROM users."UserRoles" ur
      JOIN users."Roles" o ON o."Id" = ur."RoleId" AND o."Name" = 'TenantUser'
      JOIN users."Roles" n ON n."TenantId" = o."TenantId" AND n."Name" = 'Business User'
     WHERE NOT EXISTS (SELECT 1 FROM users."UserRoles" x WHERE x."RoleId" = n."Id" AND x."UserId" = ur."UserId");
    DELETE FROM users."UserRoles" WHERE "RoleId" IN (SELECT "Id" FROM users."Roles" WHERE "Name" = 'TenantUser');
    UPDATE users."Roles" SET "IsDeleted" = true WHERE "Name" = 'TenantUser' AND "IsDeleted" = false;

    -- Users."Role" can list several roles, comma separated.
    UPDATE users."Users"
       SET "Role" = array_to_string(array_replace(regexp_split_to_array("Role", '\s*,\s*'), 'TenantUser', 'Business User'), ',')
     WHERE 'TenantUser' = ANY (regexp_split_to_array("Role", '\s*,\s*'));

    IF to_regclass('workflow."WorkflowSteps"') IS NOT NULL THEN
        UPDATE workflow."WorkflowSteps" SET "AssignedToRole" = 'Business User' WHERE "AssignedToRole" = 'TenantUser';
    END IF;
    IF to_regclass('workflow."WorkflowApprovals"') IS NOT NULL THEN
        UPDATE workflow."WorkflowApprovals" SET "AssignedToRole" = 'Business User' WHERE "AssignedToRole" = 'TenantUser';
    END IF;
    IF to_regclass('workflow."WorkflowSlas"') IS NOT NULL THEN
        UPDATE workflow."WorkflowSlas" SET "EscalateToRole" = 'Business User' WHERE "EscalateToRole" = 'TenantUser';
    END IF;
    FOR v_tbl IN
        SELECT c.table_name FROM information_schema.columns c
         WHERE c.table_schema = 'workflow' AND c.table_name LIKE 'workflow_step_instances_%' AND c.column_name = 'assigned_to_role'
    LOOP
        EXECUTE format('UPDATE workflow.%I SET assigned_to_role = %L WHERE assigned_to_role = %L',
                       v_tbl, 'Business User', 'TenantUser');
    END LOOP;
END $$;

COMMIT;
