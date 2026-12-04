using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Playground;
using SaaSApp.MultiTenancy;
using SaaSApp.Catalog;

namespace SaaSApp.Api.Services.OAuth;

/// <summary>The checks on the person behind a code or a connection.</summary>
public interface IOAuthPeople
{
    /// <summary>
    /// The same rules as creating an MCP key: MCP on for EZOFIS and the organization, "Use MCP", and the organization's
    /// read-only limit. Null when allowed.
    /// </summary>
    Task<McpProblem?> CheckAsync(Guid tenantId, string email, string scope, CancellationToken ct);

    /// <summary>A short-lived EZOFIS token for the person, or null when they can no longer sign in.</summary>
    Task<string?> SignInTokenAsync(Guid tenantId, string email, CancellationToken ct);
}

public sealed class OAuthPeople : IOAuthPeople
{
    private readonly McpSettingsService _settings;
    private readonly ITenantConnectionStringResolver _connections;
    private readonly IPlaygroundKeyGate _gate;

    public OAuthPeople(McpSettingsService settings, ITenantConnectionStringResolver connections, IPlaygroundKeyGate gate)
    {
        _settings = settings;
        _connections = connections;
        _gate = gate;
    }

    public async Task<McpProblem?> CheckAsync(Guid tenantId, string email, string scope, CancellationToken ct)
    {
        var connection = await _connections.GetConnectionStringAsync(tenantId, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return new McpProblem(StatusCodes.Status403Forbidden, "mcp_disabled", "Organization not found or inactive.");
        return await _settings.CheckKeyCreationAsync(tenantId, TenantConnectionPool.Apply(connection), email, scope, null, ct);
    }

    public async Task<string?> SignInTokenAsync(Guid tenantId, string email, CancellationToken ct)
    {
        try
        {
            var login = await _gate.InTenantAsync(tenantId, (sp, _) =>
                sp.GetRequiredService<IEzofisAuthService>().IssueApiKeyAccessTokenAsync(tenantId, email, ct), ct);
            return login.AccessToken;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }
}
