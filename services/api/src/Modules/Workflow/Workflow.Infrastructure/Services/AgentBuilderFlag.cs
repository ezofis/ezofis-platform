using Microsoft.Extensions.Configuration;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The per-tenant switch of Agent Builder (<c>AgentBuilder:Enabled</c> + optional <c>AgentBuilder:TenantIds</c> allow-list; empty list = every tenant).
/// Same keys as the web proxy's flag (package P2-D owns that side); the engine reads them directly so it needs no other package's class.
/// Default is off. A disabled tenant's Agent steps fail visibly (the failure policy routes them to review) instead of calling the agents.
/// </summary>
public static class AgentBuilderFlag
{
    public static bool IsEnabled(IConfiguration configuration, Guid tenantId)
    {
        if (!configuration.GetValue("AgentBuilder:Enabled", false))
            return false;
        var allowed = configuration.GetSection("AgentBuilder:TenantIds").Get<string[]>() ?? Array.Empty<string>();
        var list = allowed.Where(a => !string.IsNullOrWhiteSpace(a)).Select(a => a.Trim()).ToList();
        if (list.Count == 0 && configuration["AgentBuilder:TenantIds"] is { Length: > 0 } csv)
            list = csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        return list.Count == 0 || list.Any(a => Guid.TryParse(a, out var g) && g == tenantId);
    }
}
