-- Agent Builder (Phase 2, package P2-D): action dimension for role permissions -- Postgres.
-- The API applies the same DDL by itself on first use (UsersSchemaEnsurer.EnsureRoleCategoryActionsSql and
-- BuiltinRoleProvisioning), so running this script is optional. Safe to re-run. Run it against each tenant database.
--
-- A role holds a permission category (users."RolePermissions", on/off) and, for categories that declare actions
-- (today only 'agent-builder'), a set of actions: view, create, edit, delete, approve, export, manage.
-- No role names appear in enforcement: what a profile may do is the rows below.

CREATE TABLE IF NOT EXISTS users."RoleCategoryActions" (
    "RoleId"      uuid        NOT NULL,
    "CategoryKey" varchar(64) NOT NULL,
    "Action"      varchar(32) NOT NULL,
    "TenantId"    uuid        NOT NULL,
    CONSTRAINT "PK_RoleCategoryActions" PRIMARY KEY ("RoleId", "CategoryKey", "Action")
);

CREATE INDEX IF NOT EXISTS "IX_RoleCategoryActions_CategoryKey" ON users."RoleCategoryActions" ("CategoryKey");

INSERT INTO users."PermissionCategories" ("Id", "Key", "Name", "SortOrder", "IsActive")
VALUES ('a1000001-0000-4000-8000-000000000010'::uuid, 'agent-builder', 'Agent Builder', 14, true)
ON CONFLICT ("Key") DO UPDATE SET "Name" = EXCLUDED."Name", "IsActive" = true;

-- Default for now (decision 5): every existing role, built-in or custom, gets the category with ALL actions ONCE.
-- The grant log (users."BuiltinRoleCategoryGrants", key 'agent-builder.actions') makes it once-only, so an action an
-- admin removes later is not added back by a re-run. To tighten later: remove actions in Settings > Roles.
-- Requires users."BuiltinRoleCategoryGrants" (created by the API's built-in role provisioning; skip this part if it is missing).
-- Same statements as BuiltinRoleProvisioning.GrantAgentBuilderOnceSql.

INSERT INTO users."RolePermissions" ("RoleId", "PermissionKey", "TenantId")
SELECT r."Id", 'agent-builder', r."TenantId"
FROM users."Roles" r
WHERE r."IsDeleted" = false
  AND NOT EXISTS (SELECT 1 FROM users."BuiltinRoleCategoryGrants" g
                  WHERE g."RoleId" = r."Id" AND g."PermissionKey" = 'agent-builder.actions')
ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING;

INSERT INTO users."RoleCategoryActions" ("RoleId", "CategoryKey", "Action", "TenantId")
SELECT r."Id", 'agent-builder', a."Action", r."TenantId"
FROM users."Roles" r
CROSS JOIN (VALUES ('view'), ('create'), ('edit'), ('delete'), ('approve'), ('export'), ('manage')) AS a("Action")
WHERE r."IsDeleted" = false
  AND NOT EXISTS (SELECT 1 FROM users."BuiltinRoleCategoryGrants" g
                  WHERE g."RoleId" = r."Id" AND g."PermissionKey" = 'agent-builder.actions')
ON CONFLICT ("RoleId", "CategoryKey", "Action") DO NOTHING;

INSERT INTO users."BuiltinRoleCategoryGrants" ("RoleId", "PermissionKey", "GrantedAtUtc")
SELECT r."Id", 'agent-builder.actions', now()
FROM users."Roles" r
WHERE r."IsDeleted" = false
ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING;
