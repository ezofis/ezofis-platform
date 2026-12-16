-- One admin role per organization: merge "TenantAdmin" and "Tenant Admin" into "Admin".
--
-- Run once on EVERY tenant database (App and Sandbox), after the API that no longer creates TenantAdmin is deployed:
-- the older API re-creates the TenantAdmin role when it finds it missing. Then run MergeTenantAdminIntoAdmin.catalog.sql
-- once on the catalog database.
--
--   psql -v ON_ERROR_STOP=1 -d <tenant db> -f MergeTenantAdminIntoAdmin.sql
--
-- What it does, in one transaction:
--   1. Makes sure there is one live "Admin" role. A deleted Admin row is restored; with no Admin row at all, the
--      TenantAdmin row is renamed to Admin.
--   2. Gives Admin everything the old roles had: categories (including "Use MCP"), category actions and menus.
--   3. Re-links every user of an old role to Admin and removes the old links.
--   4. Sets users."Users"."Role" to Admin, and changes workflow steps, approvals and SLAs assigned to the old role names.
--   5. Soft-deletes the old roles, so they are no longer listed anywhere.
-- Safe to run again: a second run finds nothing to change.

BEGIN;

DO $$
DECLARE
    v_admin uuid;
    v_tenant uuid;
    v_old uuid[];
    v_users int;
    v_rows int;
    v_tbl text;
BEGIN
    -- 1. The Admin role.
    SELECT "Id", "TenantId" INTO v_admin, v_tenant
      FROM users."Roles" WHERE "Name" = 'Admin'
     ORDER BY "IsDeleted", "CreatedAtUtc" LIMIT 1;

    IF v_admin IS NULL THEN
        SELECT "Id", "TenantId" INTO v_admin, v_tenant
          FROM users."Roles" WHERE "Name" = 'TenantAdmin'
         ORDER BY "IsDeleted", "CreatedAtUtc" LIMIT 1;
        IF v_admin IS NULL THEN
            RAISE NOTICE 'No Admin or TenantAdmin role: nothing to do (the API creates Admin on the next request).';
            RETURN;
        END IF;
        UPDATE users."Roles"
           SET "Name" = 'Admin', "Description" = 'Administrator. Full access to everything in the organization.'
         WHERE "Id" = v_admin;
        RAISE NOTICE 'Renamed TenantAdmin role % to Admin.', v_admin;
    END IF;

    UPDATE users."Roles"
       SET "IsDeleted" = false, "Description" = 'Administrator. Full access to everything in the organization.'
     WHERE "Id" = v_admin;

    SELECT coalesce(array_agg("Id"), '{}') INTO v_old
      FROM users."Roles"
     WHERE "Name" IN ('TenantAdmin', 'Tenant Admin') AND "Id" <> v_admin;

    -- 2. Admin gets everything the old roles had (live or already deleted).
    INSERT INTO users."RolePermissions" ("RoleId", "PermissionKey", "TenantId")
    SELECT DISTINCT v_admin, rp."PermissionKey", v_tenant
      FROM users."RolePermissions" rp
     WHERE rp."RoleId" = ANY (v_old)
    ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RAISE NOTICE 'Categories added to Admin: %', v_rows;

    IF to_regclass('users."RoleCategoryActions"') IS NOT NULL THEN
        INSERT INTO users."RoleCategoryActions" ("RoleId", "CategoryKey", "Action", "TenantId")
        SELECT DISTINCT v_admin, a."CategoryKey", a."Action", v_tenant
          FROM users."RoleCategoryActions" a
         WHERE a."RoleId" = ANY (v_old)
        ON CONFLICT ("RoleId", "CategoryKey", "Action") DO NOTHING;
    END IF;

    IF to_regclass('users."RoleMenus"') IS NOT NULL THEN
        INSERT INTO users."RoleMenus" ("RoleId", "MenuId", "IsDefaultLanding", "TenantId")
        SELECT DISTINCT v_admin, m."MenuId", false, v_tenant
          FROM users."RoleMenus" m
         WHERE m."RoleId" = ANY (v_old)
           AND NOT EXISTS (SELECT 1 FROM users."RoleMenus" x WHERE x."RoleId" = v_admin AND x."MenuId" = m."MenuId");
    END IF;

    -- 3. Users of the old roles are linked to Admin instead.
    INSERT INTO users."UserRoles" ("RoleId", "UserId", "TenantId")
    SELECT DISTINCT v_admin, ur."UserId", v_tenant
      FROM users."UserRoles" ur
     WHERE ur."RoleId" = ANY (v_old)
       AND NOT EXISTS (SELECT 1 FROM users."UserRoles" x WHERE x."RoleId" = v_admin AND x."UserId" = ur."UserId");
    GET DIAGNOSTICS v_users = ROW_COUNT;
    DELETE FROM users."UserRoles" WHERE "RoleId" = ANY (v_old);
    RAISE NOTICE 'Users re-linked to Admin: %', v_users;

    -- 4. Role names stored as text.
    UPDATE users."Users" SET "Role" = 'Admin' WHERE "Role" IN ('TenantAdmin', 'Tenant Admin');
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RAISE NOTICE 'Users.Role set to Admin: %', v_rows;

    -- Users whose Users.Role is Admin are in the Admin role (what the API's role sync does too).
    INSERT INTO users."UserRoles" ("RoleId", "UserId", "TenantId")
    SELECT v_admin, u."Id", v_tenant
      FROM users."Users" u
     WHERE u."Role" = 'Admin' AND u."IsDeleted" = false
       AND NOT EXISTS (SELECT 1 FROM users."UserRoles" x WHERE x."RoleId" = v_admin AND x."UserId" = u."Id");

    IF to_regclass('workflow."WorkflowSteps"') IS NOT NULL THEN
        UPDATE workflow."WorkflowSteps" SET "AssignedToRole" = 'Admin' WHERE "AssignedToRole" IN ('TenantAdmin', 'Tenant Admin');
    END IF;
    IF to_regclass('workflow."WorkflowApprovals"') IS NOT NULL THEN
        UPDATE workflow."WorkflowApprovals" SET "AssignedToRole" = 'Admin' WHERE "AssignedToRole" IN ('TenantAdmin', 'Tenant Admin');
    END IF;
    IF to_regclass('workflow."WorkflowSlas"') IS NOT NULL THEN
        UPDATE workflow."WorkflowSlas" SET "EscalateToRole" = 'Admin' WHERE "EscalateToRole" IN ('TenantAdmin', 'Tenant Admin');
    END IF;
    FOR v_tbl IN
        SELECT c.table_name FROM information_schema.columns c
         WHERE c.table_schema = 'workflow' AND c.table_name LIKE 'workflow_step_instances_%' AND c.column_name = 'assigned_to_role'
    LOOP
        EXECUTE format('UPDATE workflow.%I SET assigned_to_role = %L WHERE assigned_to_role IN (%L, %L)',
                       v_tbl, 'Admin', 'TenantAdmin', 'Tenant Admin');
    END LOOP;

    -- 5. The old roles are no longer listed anywhere.
    UPDATE users."Roles" SET "IsDeleted" = true WHERE "Id" = ANY (v_old) AND "IsDeleted" = false;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RAISE NOTICE 'Old admin roles soft-deleted: %', v_rows;
END $$;

-- Check: expect 0 rows.
SELECT u."Email", u."Role"
  FROM users."Users" u
 WHERE u."IsDeleted" = false
   AND (u."Role" IN ('TenantAdmin', 'Tenant Admin')
        OR EXISTS (SELECT 1 FROM users."UserRoles" ur JOIN users."Roles" r ON r."Id" = ur."RoleId"
                    WHERE ur."UserId" = u."Id" AND r."Name" IN ('TenantAdmin', 'Tenant Admin')));

COMMIT;
