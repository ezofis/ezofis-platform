using System.Collections.Concurrent;
using Npgsql;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Fast-path schema ensure: skip multi-thousand-line DDL when marker tables already exist.
/// Uses per-tenant semaphores to avoid duplicate apply on concurrent first requests.
/// </summary>
internal static class TenantSchemaEnsureHelper
{
    private static readonly ConcurrentDictionary<string, byte> Applied = new(StringComparer.OrdinalIgnoreCase);
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Locks = new(StringComparer.OrdinalIgnoreCase);

    public static Task EnsureWorkflowSchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "workflow",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'Workflows' AND table_schema = 'workflow'",
            applySchema,
            cancellationToken);

    public static Task EnsureFormAccessColumnsAsync(
        Guid tenantId,
        string connectionString,
        string markerSql,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "form-access-users-v1",
            connectionString,
            markerSql,
            applySchema,
            cancellationToken);

    /// <summary>Shared form links (scripts/postgres/FormPublicLinks.sql).</summary>
    public static Task EnsureFormPublicLinksAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "form-public-links-v2",
            connectionString,
            Services.Forms.FormPublicLinkService.SchemaMarkerSql,
            applySchema,
            cancellationToken);

    public static Task EnsureDmsSchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "dms",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'Repository' AND table_schema = 'dms'",
            applySchema,
            cancellationToken);

    public static Task EnsureRepositorySchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "repository-storage-v1",
            connectionString,
            RepositorySchemaMarkerSql,
            applySchema,
            cancellationToken);

    /// <summary>
    /// The repository schema is complete only with cloud storage in it: storage bindings (StorageProviders.ConnectorId)
    /// and folder storage switches, and with the timeline's "via MCP" columns (N-06). Tenants created before those existed
    /// fail this and get the base schema again.
    /// </summary>
    internal const string RepositorySchemaMarkerSql = """
        SELECT 1
        WHERE EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'repository' AND table_name = 'Repositories')
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'repository' AND table_name = 'StorageProviders' AND column_name = 'ConnectorId')
          AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'repository' AND table_name = 'StorageSwitches')
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'repository' AND table_name = 'ItemTimelineEvents' AND column_name = 'Via')
        """;

    public static Task EnsureActivityLogSchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "activitylog",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'ApiAccessLogs' AND table_schema = 'activitylog'",
            applySchema,
            cancellationToken);

    public static Task EnsureEventLogSchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "activitylog-eventlogs",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'EventLogs' AND table_schema = 'activitylog'",
            applySchema,
            cancellationToken);

    /// <summary>
    /// Audit &amp; Logs: the row-change triggers are complete when users, workflows and repositories each have one (or the
    /// table is not in this tenant DB yet). Tables made later get theirs on the next process start.
    /// </summary>
    internal const string AuditTriggersMarkerSql = """
        SELECT 1
        WHERE to_regprocedure('activitylog.audit_row_change()') IS NOT NULL
          -- v2 keeps the row's link ids (RoleId, UserId...) in the context: replace an older function.
          AND position('''RepositoryId''' in pg_get_functiondef(to_regprocedure('activitylog.audit_row_change()'))) > 0
          -- v3 names the person from the row's CreatedBy / ModifiedBy when the session does not.
          AND position('''CreatedBy''' in pg_get_functiondef(to_regprocedure('activitylog.audit_row_change()'))) > 0
          AND NOT EXISTS (
              SELECT 1 FROM (VALUES ('users."Users"'), ('workflow."Workflows"'), ('repository."Repositories"')) AS t(name)
              WHERE to_regclass(t.name) IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM pg_trigger g
                                WHERE g.tgname = 'trg_audit_row_change' AND g.tgrelid = to_regclass(t.name)))
        """;

    public static Task EnsureAuditTriggersAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "activitylog-audittriggers-v3",
            connectionString,
            AuditTriggersMarkerSql,
            applySchema,
            cancellationToken);

    /// <summary>Audit &amp; Logs: <c>activitylog."AuditOutbox"</c>, separate from the base script so existing tenants get it too.</summary>
    public static Task EnsureAuditOutboxSchemaAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "activitylog-auditoutbox-v1",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'AuditOutbox' AND table_schema = 'activitylog'",
            applySchema,
            cancellationToken);

    public static Task EnsurePermissionCategoriesAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            // Require the full default catalog, including form, folder-create, portal, report-builder and agent-builder.
            "users-permission-categories-v4",
            connectionString,
            """
            SELECT 1
            WHERE (
                SELECT COUNT(*)
                FROM users."PermissionCategories"
                WHERE "IsActive" = true
                  AND lower("Key") IN ('dashboard', 'workflow', 'folder', 'task', 'workspace', 'settings', 'form', 'folder-create', 'portal', 'report-builder', 'agent-builder')
            ) >= 11
            AND EXISTS (
                SELECT 1 FROM users."PermissionCategories"
                WHERE lower("Key") = 'folder-create' AND "Name" = 'Folder Create')
            AND EXISTS (
                SELECT 1 FROM users."PermissionCategories"
                WHERE lower("Key") = 'report-builder' AND "Name" = 'Report Builder')
            AND EXISTS (
                SELECT 1 FROM users."PermissionCategories"
                WHERE lower("Key") = 'agent-builder' AND "Name" = 'Agent Builder')
            """,
            applySchema,
            cancellationToken);

    public static Task EnsureMenusTablesAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "users-menus-v2",
            connectionString,
            """
            SELECT 1
            WHERE (
                SELECT COUNT(*)
                FROM users."Menus"
                WHERE "IsDeleted" = false
                  AND lower("Key") IN ('form', 'folder-create', 'portal', 'report-builder')
            ) >= 4
            """,
            applySchema,
            cancellationToken);

    public static Task EnsureRoleMenusTablesAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "users-role-menus",
            connectionString,
            "SELECT 1 FROM information_schema.tables WHERE table_name = 'RoleMenus' AND table_schema = 'users'",
            applySchema,
            cancellationToken);

    public static Task EnsureExtendedUserColumnsAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "users-extended-columns",
            connectionString,
            """
            SELECT 1
            WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'PasswordExpiryDays')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'AccountExpiryDate')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'ForcePasswordResetOnLogin')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'EmployeeId')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'BusinessUnit')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'Location')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'GroupName')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'MfaMethods')
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'users' AND table_name = 'Users' AND column_name = 'SetupGuideSteps')
            """,
            applySchema,
            cancellationToken);

    /// <summary>
    /// Seeds the Admin and Business User roles (renaming TenantUser) and backfills any missing active permission categories and sidebar menus.
    /// Skips only when Admin grants every active category, every admin user (Users.Role Admin, or TenantAdmin not migrated
    /// yet) is in the Admin role,
    /// and Admin has every seeded menu, including form, folder-create, portal, and report-builder.
    /// </summary>
    public static Task EnsureBuiltinRolesAsync(
        Guid tenantId,
        string connectionString,
        Func<Task> applySchema,
        CancellationToken cancellationToken) =>
        EnsureOnceAsync(
            tenantId,
            "users-builtin-roles-v10",
            connectionString,
            """
            SELECT 1
            WHERE EXISTS (
                SELECT 1 FROM users."Roles" r
                WHERE r."Name" = 'Admin' AND r."IsDeleted" = false
            )
            AND NOT EXISTS (
                SELECT 1
                FROM users."PermissionCategories" pc
                WHERE pc."IsActive" = true
                  -- "Use MCP" is never granted automatically (BuiltinRoleProvisioning.NeverAutoGrantedCategoryKeys).
                  AND lower(pc."Key") NOT IN ('mcp', 'api-playground', 'table-configuration', 'delegation')
                  AND NOT EXISTS (
                      SELECT 1
                      FROM users."Roles" r
                      INNER JOIN users."RolePermissions" rp ON rp."RoleId" = r."Id"
                      WHERE r."Name" = 'Admin'
                        AND r."IsDeleted" = false
                        AND lower(rp."PermissionKey") = lower(pc."Key")
                  )
            )
            AND NOT EXISTS (
                SELECT 1
                FROM users."Users" u
                WHERE u."Role" IN ('Admin', 'TenantAdmin') AND u."IsDeleted" = false
                  AND NOT EXISTS (
                      SELECT 1
                      FROM users."UserRoles" ur
                      INNER JOIN users."Roles" r ON r."Id" = ur."RoleId"
                      WHERE ur."UserId" = u."Id" AND r."Name" = 'Admin' AND r."IsDeleted" = false
                  )
            )
            AND EXISTS (
                SELECT 1 FROM users."Roles" r
                WHERE r."Name" = 'Business User' AND r."IsDeleted" = false
            )
            -- The old name is gone, so nothing is left to rename.
            AND NOT EXISTS (SELECT 1 FROM users."Roles" r WHERE r."Name" = 'TenantUser' AND r."IsDeleted" = false)
            AND NOT EXISTS (SELECT 1 FROM users."Users" u WHERE u."Role" = 'TenantUser' AND u."IsDeleted" = false)
            -- Business User is not required to hold every category (admins may remove some in Roles); new
            -- categories are granted to it once via the grant log, and the Admin check above re-runs
            -- provisioning whenever a new category appears.
            AND to_regclass('users."BuiltinRoleCategoryGrants"') IS NOT NULL
            -- Agent Builder (v8): the action table exists, so the one-time "every role gets all actions" grant ran
            -- (table creation and grant run in the same provisioning pass; the grant log keeps it once-only).
            AND to_regclass('users."RoleCategoryActions"') IS NOT NULL
            AND NOT EXISTS (
                SELECT 1
                FROM users."Roles" r
                INNER JOIN users."RolePermissions" rp ON rp."RoleId" = r."Id"
                WHERE r."Name" = 'Business User'
                  AND r."IsDeleted" = false
                  AND lower(rp."PermissionKey") = 'settings'
            )
            AND EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'users' AND table_name = 'RoleMenus')
            AND (
                SELECT COUNT(*)
                FROM users."Menus" m
                INNER JOIN users."RoleMenus" rm ON rm."MenuId" = m."Id"
                INNER JOIN users."Roles" r ON r."Id" = rm."RoleId"
                WHERE r."Name" = 'Admin'
                  AND r."IsDeleted" = false
                  AND m."IsDeleted" = false
            ) >= (
                SELECT COUNT(*)
                FROM users."Menus"
                WHERE "IsDeleted" = false
            )
            AND EXISTS (
                SELECT 1
                FROM users."Menus" m
                INNER JOIN users."RoleMenus" rm ON rm."MenuId" = m."Id"
                INNER JOIN users."Roles" r ON r."Id" = rm."RoleId"
                WHERE r."Name" = 'Admin'
                  AND r."IsDeleted" = false
                  AND lower(m."Key") = 'folder-create')
            AND EXISTS (
                SELECT 1
                FROM users."Menus" m
                INNER JOIN users."RoleMenus" rm ON rm."MenuId" = m."Id"
                INNER JOIN users."Roles" r ON r."Id" = rm."RoleId"
                WHERE r."Name" = 'Admin'
                  AND r."IsDeleted" = false
                  AND lower(m."Key") = 'report-builder')
            AND EXISTS (
                SELECT 1
                FROM users."Menus" m
                INNER JOIN users."RoleMenus" rm ON rm."MenuId" = m."Id"
                INNER JOIN users."Roles" r ON r."Id" = rm."RoleId"
                WHERE r."Name" = 'Admin'
                  AND r."IsDeleted" = false
                  AND lower(m."Key") = 'form')
            AND EXISTS (
                SELECT 1
                FROM users."Menus" m
                INNER JOIN users."RoleMenus" rm ON rm."MenuId" = m."Id"
                INNER JOIN users."Roles" r ON r."Id" = rm."RoleId"
                WHERE r."Name" = 'Admin'
                  AND r."IsDeleted" = false
                  AND lower(m."Key") = 'portal')
            """,
            applySchema,
            cancellationToken);

    private static async Task EnsureOnceAsync(
        Guid tenantId,
        string schemaKey,
        string connectionString,
        string existsSql,
        Func<Task> applySchema,
        CancellationToken cancellationToken)
    {
        var cacheKey = $"{tenantId:N}:{schemaKey}";
        if (Applied.ContainsKey(cacheKey))
            return;

        if (await SchemaMarkerExistsAsync(connectionString, existsSql, cancellationToken))
        {
            Applied.TryAdd(cacheKey, 0);
            return;
        }

        var gate = Locks.GetOrAdd(cacheKey, static _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (Applied.ContainsKey(cacheKey))
                return;

            if (await SchemaMarkerExistsAsync(connectionString, existsSql, cancellationToken))
            {
                Applied.TryAdd(cacheKey, 0);
                return;
            }

            await applySchema();
            Applied.TryAdd(cacheKey, 0);
        }
        finally
        {
            gate.Release();
        }
    }

    private static async Task<bool> SchemaMarkerExistsAsync(
        string connectionString,
        string existsSql,
        CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(existsSql, connection) { CommandTimeout = 5 };
        var result = await cmd.ExecuteScalarAsync(cancellationToken);
        return result != null && result != DBNull.Value;
    }
}
