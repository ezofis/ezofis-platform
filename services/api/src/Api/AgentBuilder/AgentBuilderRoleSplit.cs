using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using SaaSApp.MultiTenancy;
using SaaSApp.Users.Domain.Entities;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Decision 3 of the Agents module (2026-11-24): out of the box only admin roles hold <c>manage</c> and <c>delete</c> in the Agent Builder
/// category, so thresholds, the gate and cost figures are really admin only. A one-time data change for accounts that already exist (they
/// were given all seven actions on every role): <see cref="IAgentBuilderRoleSplit.RunAsync"/> answers exactly what it would change (dry run,
/// reads only) or applies it. Idempotent, once per role (grant log key <see cref="GrantKey"/>), never touches admin or custom roles.
/// Role names are used here only to decide this one-time change, never for enforcement (that stays role data).
/// </summary>
public interface IAgentBuilderRoleSplit
{
    Task<RoleSplitPlan> RunAsync(Guid tenantId, bool apply, CancellationToken cancellationToken);
}

/// <summary>One built-in or custom role as read from the tenant database.</summary>
public sealed record RoleSplitInput(Guid RoleId, string Name, IReadOnlyList<string> Actions, bool AlreadySplit);

public sealed record RoleSplitRole(Guid RoleId, string Role, string Kind, IReadOnlyList<string> Current, IReadOnlyList<string> After, IReadOnlyList<string> Remove, string Action, string Reason);

public sealed record RoleSplitPlan(Guid TenantId, bool Applied, IReadOnlyList<RoleSplitRole> Roles, string? Note = null)
{
    public int RolesChanged => Roles.Count(r => r.Remove.Count > 0);

    public int ActionsRemoved => Roles.Sum(r => r.Remove.Count);

    public int CustomRolesUntouched => Roles.Count(r => r.Kind == "custom");

    /// <summary>The answer as the contract documents it (<c>contracts/agent-builder/settings-api.md</c> section 6), snake_case.</summary>
    public JsonObject ToJson()
    {
        var roles = new JsonArray();
        foreach (var r in Roles)
            roles.Add(new JsonObject
            {
                ["role"] = r.Role,
                ["kind"] = r.Kind,
                ["current"] = new JsonArray(r.Current.Select(a => (JsonNode?)JsonValue.Create(a)).ToArray()),
                ["after"] = new JsonArray(r.After.Select(a => (JsonNode?)JsonValue.Create(a)).ToArray()),
                ["remove"] = new JsonArray(r.Remove.Select(a => (JsonNode?)JsonValue.Create(a)).ToArray()),
                ["action"] = r.Action,
                ["reason"] = r.Reason,
            });
        var o = new JsonObject
        {
            ["mode"] = Applied ? "applied" : "dry_run",
            ["applied"] = Applied,
            ["tenant_id"] = TenantId.ToString("D"),
            ["roles"] = roles,
            ["summary"] = new JsonObject { ["roles_changed"] = RolesChanged, ["actions_removed"] = ActionsRemoved, ["custom_roles_untouched"] = CustomRolesUntouched },
        };
        if (Note != null)
            o["note"] = Note;
        return o;
    }
}

public static class AgentBuilderRoleSplitPlanner
{
    /// <summary>Grant-log key (users."BuiltinRoleCategoryGrants") that marks a role as already split.</summary>
    public const string GrantKey = "agent-builder.split";

    /// <summary>The actions only admin roles keep.</summary>
    public static readonly IReadOnlyList<string> AdminOnlyActions = new[] { "manage", "delete" };

    public static string KindOf(string name) =>
        name.Equals(User.RoleAdmin, StringComparison.OrdinalIgnoreCase) || name.Equals(User.RoleTenantAdmin, StringComparison.OrdinalIgnoreCase) ? "admin"
        : name.Equals(User.RoleTenantUser, StringComparison.OrdinalIgnoreCase) ? "editor"
        : "custom";

    /// <summary>Pure: what the split would do to these roles. Roles are listed by name.</summary>
    public static RoleSplitPlan Plan(Guid tenantId, IEnumerable<RoleSplitInput> roles, bool applied, string? note = null)
    {
        var rows = new List<RoleSplitRole>();
        foreach (var role in roles.OrderBy(r => r.Name, StringComparer.OrdinalIgnoreCase))
        {
            var current = role.Actions.Select(a => a.ToLowerInvariant()).Distinct().OrderBy(a => a, StringComparer.Ordinal).ToList();
            var kind = KindOf(role.Name);
            IReadOnlyList<string> remove = [];
            string reason;
            if (kind == "admin")
                reason = "Admin roles keep every action.";
            else if (kind == "custom")
                reason = "Custom roles are never changed; an admin can change them in Settings > Roles.";
            else if (role.AlreadySplit)
                reason = "Already split earlier; anything an admin changed since is kept.";
            else
            {
                remove = AdminOnlyActions.Where(current.Contains).OrderBy(a => a, StringComparer.Ordinal).ToList();
                reason = remove.Count > 0 ? "Only admin roles hold manage and delete." : "Already without manage and delete.";
            }

            rows.Add(new RoleSplitRole(role.RoleId, role.Name, kind, current, current.Where(a => !remove.Contains(a)).ToList(), remove,
                remove.Count > 0 ? "remove" : "none", reason));
        }

        return new RoleSplitPlan(tenantId, applied, rows, note);
    }
}

/// <inheritdoc />
public sealed class AgentBuilderRoleSplit : IAgentBuilderRoleSplit
{
    private readonly ITenantConnectionProvider _connections;

    public AgentBuilderRoleSplit(ITenantConnectionProvider connections) => _connections = connections;

    public async Task<RoleSplitPlan> RunAsync(Guid tenantId, bool apply, CancellationToken cancellationToken)
    {
        var conn = _connections.ConnectionString;
        if (string.IsNullOrEmpty(conn))
            return AgentBuilderRoleSplitPlanner.Plan(tenantId, [], false, "The account database is not available.");

        var options = new DbContextOptionsBuilder<UsersDbContext>();
        options.UseNpgsql(conn, npgsql => npgsql.MigrationsHistoryTable("__EFMigrationsHistory", UsersDbContext.SchemaName));
        await using var context = new UsersDbContext(options.Options, new StaticTenantProvider(tenantId));

        // Reads only. A database that never provisioned the action table has nothing to split.
        var hasActions = (await context.Database.SqlQueryRaw<bool>("SELECT to_regclass('users.\"RoleCategoryActions\"') IS NOT NULL AS \"Value\"").ToListAsync(cancellationToken)).Single();
        if (!hasActions)
            return AgentBuilderRoleSplitPlanner.Plan(tenantId, [], false, "Agent Builder roles are not set up in this account yet; nothing to change.");
        var hasLog = (await context.Database.SqlQueryRaw<bool>("SELECT to_regclass('users.\"BuiltinRoleCategoryGrants\"') IS NOT NULL AS \"Value\"").ToListAsync(cancellationToken)).Single();

        var rows = await context.Database.SqlQueryRaw<RoleActionRow>(
            "SELECT r.\"Id\" AS \"RoleId\", r.\"Name\" AS \"Name\", COALESCE(a.\"Action\", '') AS \"Action\" FROM users.\"Roles\" r " +
            "LEFT JOIN users.\"RoleCategoryActions\" a ON a.\"RoleId\" = r.\"Id\" AND a.\"CategoryKey\" = 'agent-builder' " +
            "INNER JOIN users.\"RolePermissions\" p ON p.\"RoleId\" = r.\"Id\" AND p.\"PermissionKey\" = 'agent-builder' " +
            "WHERE r.\"IsDeleted\" = false").ToListAsync(cancellationToken);
        var done = hasLog
            ? (await context.Database.SqlQueryRaw<Guid>(
                "SELECT \"RoleId\" AS \"Value\" FROM users.\"BuiltinRoleCategoryGrants\" WHERE \"PermissionKey\" = 'agent-builder.split'").ToListAsync(cancellationToken)).ToHashSet()
            : new HashSet<Guid>();

        var inputs = rows.GroupBy(r => (r.RoleId, r.Name)).Select(g => new RoleSplitInput(
            g.Key.RoleId, g.Key.Name, g.Select(x => x.Action).Where(a => a.Length > 0).ToList(), done.Contains(g.Key.RoleId)));
        var plan = AgentBuilderRoleSplitPlanner.Plan(tenantId, inputs, applied: false);
        if (!apply)
            return plan;

        await context.Database.ExecuteSqlRawAsync(
            "CREATE TABLE IF NOT EXISTS users.\"BuiltinRoleCategoryGrants\" (\"RoleId\" uuid NOT NULL, \"PermissionKey\" varchar(100) NOT NULL, " +
            "\"GrantedAtUtc\" timestamptz NOT NULL DEFAULT now(), CONSTRAINT \"PK_BuiltinRoleCategoryGrants\" PRIMARY KEY (\"RoleId\", \"PermissionKey\"));", cancellationToken);
        await using var tx = await context.Database.BeginTransactionAsync(cancellationToken);
        foreach (var role in plan.Roles.Where(r => r.Kind == "editor" && !done.Contains(r.RoleId)))
        {
            foreach (var action in role.Remove)
                await context.Database.ExecuteSqlAsync(
                    $"DELETE FROM users.\"RoleCategoryActions\" WHERE \"RoleId\" = {role.RoleId} AND \"CategoryKey\" = 'agent-builder' AND \"Action\" = {action}", cancellationToken);
            await context.Database.ExecuteSqlAsync(
                $"INSERT INTO users.\"BuiltinRoleCategoryGrants\" (\"RoleId\", \"PermissionKey\", \"GrantedAtUtc\") VALUES ({role.RoleId}, {AgentBuilderRoleSplitPlanner.GrantKey}, now()) ON CONFLICT (\"RoleId\", \"PermissionKey\") DO NOTHING",
                cancellationToken);
        }

        await tx.CommitAsync(cancellationToken);
        return plan with { Applied = true };
    }

    public sealed class RoleActionRow
    {
        public Guid RoleId { get; set; }

        public string Name { get; set; } = string.Empty;

        public string Action { get; set; } = string.Empty;
    }
}
