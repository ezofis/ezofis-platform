namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>The seven Agent Builder actions (category <c>agent-builder</c>); same keys as <c>PermissionActions</c> in the Users module.</summary>
public static class AgentActions
{
    public const string View = "view";
    public const string Create = "create";
    public const string Edit = "edit";
    public const string Delete = "delete";
    public const string Approve = "approve";
    public const string Export = "export";
    public const string Manage = "manage";

    public static readonly IReadOnlyList<string> All = new[] { View, Create, Edit, Delete, Approve, Export, Manage };
}

/// <summary>The effective Agent Builder permissions of the current caller. IsStaff = platform staff (the agents service role <c>staff</c>).</summary>
public sealed record AgentPermissions(bool IsStaff, IReadOnlySet<string> Actions, bool IsTenantAdmin = false)
{
    public bool Has(string action) => IsStaff || Actions.Contains(action);

    /// <summary>
    /// Decision D11: only a Tenant Admin or EZOFIS staff sees a run's technical side (model, tokens, cost, run id, raw trace). Everyone else gets
    /// the plain-language record; the API removes the rest from the response itself.
    /// </summary>
    public bool CanSeeRunInternals => IsStaff || IsTenantAdmin;
}

/// <summary>
/// Contract 4.4 (P2-D). Computes the caller's permissions from role data only (no role names in enforcement), so tightening a profile later
/// is a data change. The route -> action table is configuration (<c>AgentBuilder:RouteActions</c>).
/// </summary>
public interface IAgentBuilderAuthorizer
{
    Task<AgentPermissions> GetPermissionsAsync(CancellationToken cancellationToken = default);

    /// <summary>True when the caller holds <paramref name="action"/> (staff always).</summary>
    Task<bool> HasAsync(string action, CancellationToken cancellationToken = default);
}
