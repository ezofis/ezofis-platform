using System.Security.Claims;
using System.Text.RegularExpressions;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services.Templates;

/// <summary>Whether the caller may create something in a module, which is what listing and using its templates needs.</summary>
public interface ITemplateCreateAccess
{
    Task<bool> CanCreateAsync(string module, ClaimsPrincipal user, CancellationToken cancellationToken = default);
}

/// <summary>
/// Tenant admins always may. Agents use the Agent Builder "create" action. Every other module uses the same permission
/// key the web app checks before it shows that module's create or settings entry.
/// </summary>
public sealed class TemplateCreateAccess : ITemplateCreateAccess
{
    private static readonly IReadOnlyDictionary<string, string[]> Keys = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
    {
        [TemplateModules.Workflows] = ["workflow", "workflows"],
        [TemplateModules.Forms] = ["form", "forms"],
        [TemplateModules.Folders] = ["folder-create", "folder-creation", "folder-configuration"],
        [TemplateModules.Tables] = ["settings"],
    };

    private readonly IAgentBuilderAuthorizer _agents;
    private readonly IRoleRepository _roles;

    public TemplateCreateAccess(IAgentBuilderAuthorizer agents, IRoleRepository roles)
    {
        _agents = agents;
        _roles = roles;
    }

    public async Task<bool> CanCreateAsync(string module, ClaimsPrincipal user, CancellationToken cancellationToken = default)
    {
        if (!TemplateModules.IsKnown(module) || user.Identity?.IsAuthenticated != true)
            return false;
        if (AgentBuilderAuthorizer.IsTenantAdmin(user))
            return true;
        if (string.Equals(module, TemplateModules.Agents, StringComparison.OrdinalIgnoreCase))
            return await _agents.HasAsync(AgentActions.Create, cancellationToken);

        var raw = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub") ?? user.FindFirstValue("userId");
        if (!Guid.TryParse(raw, out var userId))
            return false;
        var roleName = user.FindFirstValue(ClaimTypes.Role) ?? user.FindFirstValue("role");
        var held = await _roles.ListPermissionKeysForUserAsync(userId, roleName, cancellationToken);
        var wanted = Keys[module];
        return held.Any(k => wanted.Contains(Normalize(k), StringComparer.Ordinal));
    }

    private static string Normalize(string key) =>
        Regex.Replace(key.Trim().ToLowerInvariant().Replace("&", "and"), @"[^\w]+", "-").Trim('-');
}
