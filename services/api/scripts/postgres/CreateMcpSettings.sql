-- Tenant DB: MCP (coding assistants) settings -- Postgres.
-- The API applies this by itself on first use (McpStore.EnsureSchemaAsync, once per tenant per API process), so running
-- it by hand is optional. Safe to re-run. Design: docs/architecture/mcp-server-design.md sections 4.4 and 9.5.

CREATE SCHEMA IF NOT EXISTS mcp;

-- One row per organization. MCP is OFF until a Tenant Admin switches it on and acknowledges the notice.
CREATE TABLE IF NOT EXISTS mcp.settings (
    "Id"                  smallint     NOT NULL DEFAULT 1 CONSTRAINT "PK_mcp_settings" PRIMARY KEY CONSTRAINT "CK_mcp_settings_single" CHECK ("Id" = 1),
    "Enabled"             boolean      NOT NULL DEFAULT false,
    "AcknowledgedByName"  varchar(256) NULL,
    "AcknowledgedByEmail" varchar(256) NULL,
    "AcknowledgedAtUtc"   timestamptz  NULL,
    -- NULL = every toolset allowed; otherwise the toolsets the organization allows.
    "ToolsetsAllowed"     text[]       NULL,
    -- When true only 'mcp-read' keys can be made, and existing 'mcp' keys act as read-only.
    "ReadOnlyKeys"        boolean      NOT NULL DEFAULT false,
    "UpdatedByEmail"      varchar(256) NULL,
    "UpdatedAtUtc"        timestamptz  NULL
);

-- The toolsets each person chose for their MCP connections (ezofis_toolsets). Email is stored lower case.
CREATE TABLE IF NOT EXISTS mcp.user_toolsets (
    "Email"        varchar(256) NOT NULL CONSTRAINT "PK_mcp_user_toolsets" PRIMARY KEY,
    "Toolsets"     text[]       NOT NULL,
    "UpdatedAtUtc" timestamptz  NOT NULL
);

-- Permission category "Use MCP (coding assistants)" (on/off, no actions). It is never granted by default, not even to
-- admin roles (BuiltinRoleProvisioning leaves it out): a Tenant Admin picks the roles on Settings > MCP or Settings > Roles.
DO $$
BEGIN
    IF to_regclass('users."PermissionCategories"') IS NOT NULL THEN
        INSERT INTO users."PermissionCategories" ("Id", "Key", "Name", "SortOrder", "IsActive")
        VALUES ('a1000001-0000-4000-8000-000000000011'::uuid, 'mcp', 'Use MCP (coding assistants)', 15, true)
        ON CONFLICT ("Key") DO UPDATE SET "Name" = EXCLUDED."Name", "IsActive" = true;
        -- Permission category "API Playground" (on/off): chosen per role on Settings > Roles; Admin always has it.
        INSERT INTO users."PermissionCategories" ("Id", "Key", "Name", "SortOrder", "IsActive")
        VALUES ('a1000001-0000-4000-8000-000000000012'::uuid, 'api-playground', 'API Playground', 16, true),
               ('a1000001-0000-4000-8000-000000000013'::uuid, 'table-configuration', 'Table Configuration', 17, true),
               ('a1000001-0000-4000-8000-000000000014'::uuid, 'delegation', 'Delegation', 18, true)
        ON CONFLICT ("Key") DO UPDATE SET "Name" = EXCLUDED."Name", "IsActive" = true;
    END IF;
END $$;
