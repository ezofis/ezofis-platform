using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Middleware;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain;
using SaaSApp.Users.Infrastructure.Persistence;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>Makes sure the tenant database has the Agent Builder category, the action table and the one-time default grant.</summary>
public interface IAgentBuilderSchemaEnsurer
{
    Task EnsureAsync(Guid tenantId, CancellationToken cancellationToken);
}

/// <inheritdoc />
public sealed class AgentBuilderSchemaEnsurer : IAgentBuilderSchemaEnsurer
{
    private readonly ITenantConnectionProvider _connections;

    public AgentBuilderSchemaEnsurer(ITenantConnectionProvider connections) => _connections = connections;

    public async Task EnsureAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var conn = _connections.ConnectionString;
        if (string.IsNullOrEmpty(conn))
            return;

        await TenantSchemaEnsureHelper.EnsurePermissionCategoriesAsync(
            tenantId, conn, () => UsersSchemaEnsurer.EnsurePermissionCategoriesAsync(conn, cancellationToken), cancellationToken);
        await TenantSchemaEnsureHelper.EnsureBuiltinRolesAsync(
            tenantId, conn, () => EnsureBuiltinRolesAsync(tenantId, conn, cancellationToken), cancellationToken);
    }

    private static async Task EnsureBuiltinRolesAsync(Guid tenantId, string connectionString, CancellationToken cancellationToken)
    {
        var options = new DbContextOptionsBuilder<UsersDbContext>();
        options.UseNpgsql(connectionString, npgsql =>
            npgsql.MigrationsHistoryTable("__EFMigrationsHistory", UsersDbContext.SchemaName));
        await using var context = new UsersDbContext(options.Options, new StaticTenantProvider(tenantId));
        await BuiltinRoleProvisioning.EnsureAsync(context, tenantId, cancellationToken);
    }
}

/// <summary>
/// The caller's effective Agent Builder permissions, from role data only: the union of the actions of the user's roles that hold the
/// <c>agent-builder</c> category (<c>users."RoleCategoryActions"</c>). Platform staff (<see cref="PlatformStaffHandler"/>) hold every action.
/// No role name appears here: the built-in profiles are granted all actions by default (data), so removing an action from any
/// profile in Settings > Roles denies it on the next request.
/// </summary>
public sealed class AgentBuilderAuthorizer : IAgentBuilderAuthorizer
{
    private readonly IHttpContextAccessor _http;
    private readonly ITenantProvider _tenant;
    private readonly IRoleActionRepository _actions;
    private readonly IAgentBuilderSchemaEnsurer _schema;
    private readonly PlatformStaffOptions _staff;
    private AgentPermissions? _cached;

    public AgentBuilderAuthorizer(
        IHttpContextAccessor http,
        ITenantProvider tenant,
        IRoleActionRepository actions,
        IAgentBuilderSchemaEnsurer schema,
        IOptions<PlatformStaffOptions> staff)
    {
        _http = http;
        _tenant = tenant;
        _actions = actions;
        _schema = schema;
        _staff = staff.Value;
    }

    private static readonly IReadOnlySet<string> None = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    public async Task<AgentPermissions> GetPermissionsAsync(CancellationToken cancellationToken = default)
    {
        if (_cached != null)
            return _cached;

        var user = _http.HttpContext?.User;
        if (user?.Identity?.IsAuthenticated != true)
            return new AgentPermissions(false, None);

        if (PlatformStaffHandler.IsPlatformStaff(user, _staff))
            return _cached = new AgentPermissions(true, new HashSet<string>(AgentActions.All, StringComparer.OrdinalIgnoreCase));

        var userId = UserId(user);
        var tenantId = _tenant.GetTenantId();
        if (userId == null || tenantId == null)
            return new AgentPermissions(false, None);

        await _schema.EnsureAsync(tenantId.Value, cancellationToken);
        var held = await _actions.GetEffectiveAsync(userId.Value, PermissionCategoryActionCatalog.AgentBuilderKey, cancellationToken);
        // Only the seven known actions ever leave this method.
        var known = AgentActions.All.Where(held.Contains).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return _cached = new AgentPermissions(false, known, IsTenantAdmin(user));
    }

    private static readonly string[] AdminRoles = { "Admin", "Administrator", "TenantAdmin" };

    /// <summary>The caller holds the Tenant Admin role (a role claim of the token this API issued). Role names are used only for this
    /// display decision (what a run record shows), never for who may edit or run an agent.</summary>
    public static bool IsTenantAdmin(ClaimsPrincipal user) =>
        user.Claims.Any(c => (c.Type == "role" || c.Type == ClaimTypes.Role) && AdminRoles.Contains(c.Value, StringComparer.OrdinalIgnoreCase));

    public async Task<bool> HasAsync(string action, CancellationToken cancellationToken = default) =>
        (await GetPermissionsAsync(cancellationToken)).Has(action);

    public static Guid? UserId(ClaimsPrincipal user)
    {
        var sub = user.FindFirstValue(JwtRegisteredClaimNames.Sub)
            ?? user.FindFirstValue("sub")
            ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? user.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }
}
