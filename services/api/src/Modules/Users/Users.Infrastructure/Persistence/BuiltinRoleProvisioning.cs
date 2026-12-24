using Microsoft.EntityFrameworkCore;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Users.Infrastructure.Persistence;

public sealed class BuiltinRoleProvisioning : IBuiltinRoleProvisioning
{
    /// <summary>
    /// Categories only Admin gets by default. The builtin Business User role never has them
    /// (removed if present), so e.g. the Settings menu is hidden from ordinary users. Admins can
    /// still grant them to specific users through a custom role.
    /// </summary>
    private static readonly HashSet<string> AdminOnlyCategoryKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "settings"
    };

    /// <summary>
    /// Categories no builtin role is ever given automatically, not even Admin: "Use MCP (coding assistants)" is granted
    /// only by an admin choosing roles (MCP design 4.4). Unlike <see cref="AdminOnlyCategoryKeys"/> they are never removed
    /// from a role either, so an admin's grant stays.
    /// </summary>
    internal static readonly HashSet<string> NeverAutoGrantedCategoryKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "mcp"
    };

    /// <summary>Grant-log key of the one-time Agent Builder default (category + all actions) per role.</summary>
    internal const string AgentBuilderGrantKey = "agent-builder.actions";

    /// <summary>
    /// Decision 5 (2026-11-14): for now EVERY role, built-in or custom, gets Agent Builder with ALL seven actions, once.
    /// Roles already in the grant log are skipped, so an action an admin removes later is never added back. Tightening is a
    /// data change (Settings > Roles), not a code change. Mirrored in scripts/postgres/AddRoleCategoryActions.sql.
    /// </summary>
    internal const string GrantAgentBuilderOnceSql = """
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
        """;

    /// <summary>
    /// Renames the builtin TenantUser role to "Business User" in this tenant database: the role row (keeping its permissions,
    /// menus and members), users' role text and workflow assignments. Safe to run again.
    /// Mirrored in scripts/postgres/RenameTenantUserToBusinessUser.sql.
    /// </summary>
    internal const string RenameTenantUserRoleSql = """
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
        """;

    private readonly UsersDbContext _context;
    private readonly ITenantContext _tenantContext;

    public BuiltinRoleProvisioning(UsersDbContext context, ITenantContext tenantContext)
    {
        _context = context;
        _tenantContext = tenantContext;
    }

    public async Task EnsureBuiltinRolesAsync(CancellationToken cancellationToken = default)
    {
        var tenantId = _tenantContext.TenantId
            ?? throw new InvalidOperationException("TenantId is required to ensure builtin roles.");

        await EnsureCoreAsync(_context, tenantId, cancellationToken);
        await _context.SaveChangesAsync(cancellationToken);
        await GrantAgentBuilderDefaultsAsync(_context, cancellationToken);
    }

    public async Task SyncUserMembershipAsync(Guid userId, string? roleName, CancellationToken cancellationToken = default)
    {
        var tenantId = _tenantContext.TenantId
            ?? throw new InvalidOperationException("TenantId is required to sync builtin role membership.");

        var roles = await EnsureRolesExistAsync(_context, tenantId, cancellationToken);
        await SyncOneUserAsync(_context, tenantId, userId, roleName, roles, cancellationToken);
    }

    /// <summary>Ensures builtin roles/permissions/membership for a tenant using an explicit DbContext (signup / middleware).</summary>
    public static async Task EnsureAsync(
        UsersDbContext context,
        Guid tenantId,
        CancellationToken cancellationToken = default)
    {
        await EnsureCoreAsync(context, tenantId, cancellationToken);
        await context.SaveChangesAsync(cancellationToken);
        await GrantAgentBuilderDefaultsAsync(context, cancellationToken);
    }

    /// <summary>
    /// Creates users."RoleCategoryActions" and gives every role without a grant-log entry the Agent Builder category with all
    /// actions (once). Runs after the roles are saved; needs the grant log table (created while the roles were ensured).
    /// </summary>
    internal static async Task GrantAgentBuilderDefaultsAsync(UsersDbContext context, CancellationToken cancellationToken)
    {
        await EnsureGrantLogTableAsync(context, cancellationToken);
        await UsersSchemaEnsurer.EnsureRoleCategoryActionsAsync(context, cancellationToken);
        await context.Database.ExecuteSqlRawAsync(GrantAgentBuilderOnceSql, cancellationToken);
    }

    /// <summary>A role created from now on is logged as already handled, so the one-time default does not touch it.</summary>
    internal static Task RecordAgentBuilderGrantAsync(UsersDbContext context, Guid roleId, CancellationToken cancellationToken) =>
        context.Database.ExecuteSqlAsync($"""
            INSERT INTO users."BuiltinRoleCategoryGrants" ("RoleId", "PermissionKey", "GrantedAtUtc")
            VALUES ({roleId}, {AgentBuilderGrantKey}, now())
            ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING
            """, cancellationToken);

    private static async Task EnsureCoreAsync(
        UsersDbContext context,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        var roles = await EnsureRolesExistAsync(context, tenantId, cancellationToken);
        await UsersSchemaEnsurer.EnsureRoleMenusTablesAsync(context, cancellationToken);
        await EnsureRoleMenusAsync(context, tenantId, roles.Admin.Id, cancellationToken);
        await EnsureRoleMenusAsync(context, tenantId, roles.BusinessUser.Id, cancellationToken);
        await SyncAllMembershipsAsync(context, tenantId, roles, cancellationToken);
    }

    /// <summary>The builtin roles. There is one admin role, Admin: the old owner role TenantAdmin is no longer created.</summary>
    private sealed record BuiltinRoles(Role Admin, Role BusinessUser)
    {
        public IEnumerable<Guid> Ids => [Admin.Id, BusinessUser.Id];
    }

    private static async Task<BuiltinRoles> EnsureRolesExistAsync(
        UsersDbContext context,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        // Before the roles are looked up by name, so an existing TenantUser role is renamed, not duplicated.
        await context.Database.ExecuteSqlRawAsync(RenameTenantUserRoleSql, cancellationToken);

        var adminRole = await GetOrCreateBuiltinRoleAsync(
            context,
            tenantId,
            User.RoleAdmin,
            "Administrator. Full access to everything in the organization.",
            cancellationToken);
        var businessUserRole = await GetOrCreateBuiltinRoleAsync(
            context,
            tenantId,
            User.RoleBusinessUser,
            "Standard business user.",
            cancellationToken,
            excludedKeys: AdminOnlyCategoryKeys);
        return new BuiltinRoles(adminRole, businessUserRole);
    }

    private static async Task<Role> GetOrCreateBuiltinRoleAsync(
        UsersDbContext context,
        Guid tenantId,
        string roleName,
        string description,
        CancellationToken cancellationToken,
        IReadOnlySet<string>? excludedKeys = null)
    {
        var categoryKeys = await context.PermissionCategories
            .AsNoTracking()
            .Where(c => c.IsActive)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.Key)
            .Select(c => c.Key)
            .ToListAsync(cancellationToken);

        // Always include folder, settings (configuration), and the other sidebar categories
        // even if the catalog query is empty on a brand-new tenant.
        foreach (var (_, key, _, _) in PermissionCategoryDefaults.All)
        {
            if (!categoryKeys.Contains(key, StringComparer.OrdinalIgnoreCase))
                categoryKeys.Add(key);
        }

        if (excludedKeys is { Count: > 0 })
            categoryKeys.RemoveAll(excludedKeys.Contains);
        categoryKeys.RemoveAll(NeverAutoGrantedCategoryKeys.Contains);

        await EnsureGrantLogTableAsync(context, cancellationToken);

        var existing = await context.Roles
            .Include(r => r.Permissions)
            .FirstOrDefaultAsync(r => r.Name == roleName, cancellationToken);

        if (existing != null)
        {
            if (string.Equals(roleName, User.RoleAdmin, StringComparison.OrdinalIgnoreCase))
            {
                // Admin always has every category (except the never-auto-granted ones such as MCP).
                EnsureAllCategoryPermissions(existing, categoryKeys);
            }
            else
            {
                // Business User: grant each category once (when it is new), so a permission an
                // admin removed in Roles is not added back on the next tenant ensure.
                await GrantNewCategoriesOnceAsync(context, existing, categoryKeys, cancellationToken);
            }

            RemoveExcludedPermissions(existing, excludedKeys);
            return existing;
        }

        var role = Role.Create(tenantId, roleName, description);
        if (categoryKeys.Count > 0)
            role.AssignPermissions(categoryKeys);

        await context.Roles.AddAsync(role, cancellationToken);
        await RecordGrantsAsync(context, role.Id, categoryKeys, cancellationToken);
        return role;
    }

    /// <summary>
    /// Grants categories this role has never been given (new categories). Categories already in the
    /// grant log are left alone even if the role no longer has them -- an admin removed them.
    /// </summary>
    private static async Task GrantNewCategoriesOnceAsync(
        UsersDbContext context,
        Role role,
        IReadOnlyList<string> categoryKeys,
        CancellationToken cancellationToken)
    {
        var logged = await context.Database
            .SqlQuery<string>($"""
                SELECT "PermissionKey" AS "Value"
                FROM users."BuiltinRoleCategoryGrants"
                WHERE "RoleId" = {role.Id}
                """)
            .ToListAsync(cancellationToken);

        if (logged.Count == 0)
        {
            // First run with the grant log: treat the role's current permissions and every current
            // category as already granted, so earlier removals made in Roles are respected.
            await RecordGrantsAsync(
                context,
                role.Id,
                categoryKeys.Concat(role.Permissions.Select(p => p.PermissionKey)),
                cancellationToken);
            return;
        }

        var loggedSet = new HashSet<string>(logged, StringComparer.OrdinalIgnoreCase);
        var newKeys = categoryKeys.Where(k => !loggedSet.Contains(k)).ToList();
        if (newKeys.Count == 0)
            return;

        var has = new HashSet<string>(role.Permissions.Select(p => p.PermissionKey), StringComparer.OrdinalIgnoreCase);
        var toGrant = newKeys.Where(k => !has.Contains(k)).ToList();
        if (toGrant.Count > 0)
            role.AssignPermissions(toGrant);

        await RecordGrantsAsync(context, role.Id, newKeys, cancellationToken);
    }

    private static async Task RecordGrantsAsync(
        UsersDbContext context,
        Guid roleId,
        IEnumerable<string> keys,
        CancellationToken cancellationToken)
    {
        foreach (var key in keys.Where(k => !string.IsNullOrWhiteSpace(k)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var normalized = key.Trim();
            await context.Database.ExecuteSqlAsync($"""
                INSERT INTO users."BuiltinRoleCategoryGrants" ("RoleId", "PermissionKey", "GrantedAtUtc")
                VALUES ({roleId}, {normalized}, now())
                ON CONFLICT ("RoleId", "PermissionKey") DO NOTHING
                """, cancellationToken);
        }
    }

    private static Task EnsureGrantLogTableAsync(UsersDbContext context, CancellationToken cancellationToken) =>
        context.Database.ExecuteSqlRawAsync("""
            CREATE TABLE IF NOT EXISTS users."BuiltinRoleCategoryGrants" (
                "RoleId" uuid NOT NULL,
                "PermissionKey" varchar(100) NOT NULL,
                "GrantedAtUtc" timestamptz NOT NULL DEFAULT now(),
                CONSTRAINT "PK_BuiltinRoleCategoryGrants" PRIMARY KEY ("RoleId", "PermissionKey")
            );
            """, cancellationToken);

    /// <summary>Grant any missing active permission categories onto a builtin role (does not remove existing).</summary>
    private static void EnsureAllCategoryPermissions(Role role, IReadOnlyList<string> categoryKeys)
    {
        if (categoryKeys.Count == 0)
            return;

        var existing = new HashSet<string>(
            role.Permissions.Select(p => p.PermissionKey),
            StringComparer.OrdinalIgnoreCase);
        var missing = categoryKeys.Where(k => !existing.Contains(k)).ToList();
        if (missing.Count > 0)
            role.AssignPermissions(missing);
    }

    /// <summary>Drop admin-only categories a builtin role was granted earlier (e.g. settings on Business User).</summary>
    private static void RemoveExcludedPermissions(Role role, IReadOnlySet<string>? excludedKeys)
    {
        if (excludedKeys is { Count: > 0 })
            role.RemovePermissions(excludedKeys);
    }

    /// <summary>
    /// Link every sidebar menu onto the builtin role. Dashboard is the default landing page
    /// when the role has none yet. Does not remove menus an admin already customized.
    /// </summary>
    private static async Task EnsureRoleMenusAsync(
        UsersDbContext context,
        Guid tenantId,
        Guid roleId,
        CancellationToken cancellationToken)
    {
        var menus = await context.Menus
            .AsNoTracking()
            .OrderBy(m => m.SortOrder)
            .ThenBy(m => m.Key)
            .Select(m => new { m.Id, m.Key })
            .ToListAsync(cancellationToken);

        if (menus.Count == 0)
            return;

        var existing = await context.RoleMenus
            .Where(rm => rm.RoleId == roleId)
            .Select(rm => new { rm.MenuId, rm.IsDefaultLanding })
            .ToListAsync(cancellationToken);

        var existingIds = existing.Select(rm => rm.MenuId).ToHashSet();
        var hasDefault = existing.Any(rm => rm.IsDefaultLanding);

        foreach (var menu in menus)
        {
            if (!existingIds.Add(menu.Id))
                continue;

            var isDefault = !hasDefault
                && string.Equals(menu.Key, "dashboard", StringComparison.OrdinalIgnoreCase);
            if (isDefault)
                hasDefault = true;

            await context.RoleMenus.AddAsync(
                RoleMenu.Create(tenantId, roleId, menu.Id, isDefault),
                cancellationToken);
        }
    }

    /// <summary>
    /// Builtin role a user's Users.Role maps to (Admin, Business User), or null for custom roles. The old owner role name
    /// TenantAdmin maps to Admin, so a user not migrated yet is linked to Admin and gets what Admin is given (MCP included).
    /// </summary>
    private static Guid? BuiltinRoleIdFor(string? roleName, BuiltinRoles roles)
    {
        var trimmed = roleName?.Trim();
        if (User.IsAdminRole(trimmed))
            return roles.Admin.Id;
        if (User.IsBusinessUserRole(trimmed))
            return roles.BusinessUser.Id;
        return null;
    }

    private static async Task SyncAllMembershipsAsync(
        UsersDbContext context,
        Guid tenantId,
        BuiltinRoles roles,
        CancellationToken cancellationToken)
    {
        var users = await context.Users
            .AsNoTracking()
            .Where(u => u.Role == User.RoleTenantAdmin || u.Role == User.RoleAdmin || u.Role == User.RoleBusinessUser)
            .Select(u => new { u.Id, u.Role })
            .ToListAsync(cancellationToken);

        // Each user belongs to exactly the builtin role matching Users.Role
        // (TenantAdmin users, not migrated yet, -> the Admin role).
        var wanted = users
            .Select(u => (RoleId: BuiltinRoleIdFor(u.Role, roles)!.Value, UserId: u.Id))
            .ToHashSet();

        var builtinIds = roles.Ids.ToList();
        var existing = await context.UserRoles
            .Where(ur => builtinIds.Contains(ur.RoleId))
            .ToListAsync(cancellationToken);

        foreach (var ur in existing)
        {
            if (!wanted.Contains((ur.RoleId, ur.UserId)))
                context.UserRoles.Remove(ur);
        }

        var existingPairs = existing
            .Select(ur => (ur.RoleId, ur.UserId))
            .ToHashSet();

        foreach (var (roleId, userId) in wanted)
        {
            if (existingPairs.Add((roleId, userId)))
                await context.UserRoles.AddAsync(UserRole.Create(tenantId, roleId, userId), cancellationToken);
        }
    }

    private static async Task SyncOneUserAsync(
        UsersDbContext context,
        Guid tenantId,
        Guid userId,
        string? roleName,
        BuiltinRoles roles,
        CancellationToken cancellationToken)
    {
        var wantedRoleId = BuiltinRoleIdFor(roleName, roles);
        var builtinIds = roles.Ids.ToList();

        var memberships = await context.UserRoles
            .Where(ur => ur.UserId == userId && builtinIds.Contains(ur.RoleId))
            .ToListAsync(cancellationToken);

        foreach (var ur in memberships)
        {
            if (ur.RoleId != wantedRoleId)
                context.UserRoles.Remove(ur);
        }

        if (wantedRoleId is Guid roleId && memberships.All(ur => ur.RoleId != roleId))
            await context.UserRoles.AddAsync(UserRole.Create(tenantId, roleId, userId), cancellationToken);
    }
}
