using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Catalog.Entities;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// MCP (coding assistants): the organization's settings, MCP keys and activity for Tenant Admins (browser only: keys can
/// never reach <c>/api/mcp/settings</c>, <c>/api/mcp/keys</c> or <c>/api/mcp/activity</c>), and the session and toolset
/// routes the EZOFIS MCP server calls with an MCP key. Design: <c>docs/architecture/mcp-server-design.md</c> 4.4, 4.5, 9.5.
/// </summary>
[ApiController]
[Route("api/mcp")]
public sealed class McpController : ControllerBase
{
    private readonly McpSettingsService _settings;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;

    public McpController(
        McpSettingsService settings,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        ITenantConnectionStringResolver connectionResolver)
    {
        _settings = settings;
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _connectionResolver = connectionResolver;
    }

    /// <summary>The organization's MCP settings: the switch, who acknowledged the notice, roles with "Use MCP", toolsets, read-only keys.</summary>
    [HttpGet("settings")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> GetSettings(CancellationToken ct)
    {
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        return Ok(await SettingsViewAsync(tenant!, ct));
    }

    /// <summary>Change the organization's MCP settings. Switching MCP on needs <c>acknowledge_notice: true</c>.</summary>
    [HttpPut("settings")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> PutSettings([FromBody] McpSettingsRequest? request, CancellationToken ct)
    {
        if (request is null)
            return BadRequest(new { error = "invalid", message = "A body is required." });
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;

        var problem = await _settings.SaveAsync(tenant!.Id, tenant.Connection,
            new McpSettingsChange(request.Enabled, request.AcknowledgeNotice == true, request.Roles, request.ToolsetsAllowed, request.ReadOnlyKeys),
            PersonName(), Email(), ct);
        if (problem is not null)
            return Problem(problem);
        return Ok(await SettingsViewAsync(tenant, ct));
    }

    /// <summary>Every active MCP key of the organization (hint, owner, scope, created, expiry, last used, client). Never the keys.</summary>
    [HttpGet("keys")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> ListKeys(CancellationToken ct)
    {
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        var keys = (await _settings.ListKeysAsync(tenant!.Connection, ct)).ToList();
        var oauth = HttpContext.RequestServices.GetRequiredService<OAuthService>();
        if (oauth.Enabled)
        {
            keys.AddRange((await oauth.ConnectionsAsync(tenant.Id, null, ct)).Select(g => new McpKeyRow(
                g.Id, g.Email, g.Hint, g.ClientName + " (connected app)", g.Scope, g.CreatedAtUtc, g.ExpiresAtUtc,
                g.LastUsedAtUtc, g.ClientName)));
        }

        return Ok(new
        {
            keys = keys.Select(k => new
            {
                id = k.Id,
                owner = k.Email,
                hint = k.KeyHint,
                name = k.KeyLabel,
                scope = k.Scope,
                created_at = k.CreatedAtUtc,
                expires_at = k.ExpiresAtUtc,
                last_used_at = k.LastUsedAtUtc,
                client = k.LastClient
            })
        });
    }

    /// <summary>Revoke one MCP key of anyone in the organization. It stops working within a minute.</summary>
    [HttpDelete("keys/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> RevokeKey(Guid id, CancellationToken ct)
    {
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        var revoked = await _settings.RevokeAsync(tenant!.Id, tenant.Connection, id, ct)
                      + await RevokeConnectionsAsync(tenant.Id, id, ct);
        return revoked > 0
            ? Ok(new { revoked, message = "Key revoked. It stops working within a minute." })
            : NotFound(new { error = "not_found", message = "MCP key not found." });
    }

    /// <summary>Revoke every MCP key of the organization. They stop working within a minute.</summary>
    [HttpPost("keys/revoke-all")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> RevokeAll(CancellationToken ct)
    {
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        var revoked = await _settings.RevokeAsync(tenant!.Id, tenant.Connection, null, ct)
                      + await RevokeConnectionsAsync(tenant.Id, null, ct);
        return Ok(new { revoked, message = "MCP keys revoked. They stop working within a minute." });
    }

    /// <summary>The latest MCP calls of the organization (who, tool, client, when, result); <paramref name="limit"/> 1-100.</summary>
    [HttpGet("activity")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Activity([FromQuery] int limit = McpSettingsService.MaxActivity, CancellationToken ct = default)
    {
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        var rows = await _settings.ActivityAsync(tenant!.Connection, limit, ct);
        return Ok(new
        {
            calls = rows.Select(r => new
            {
                at = r.RequestedAtUtc,
                person = r.Email,
                key_hint = r.KeyHint,
                tool = r.Tool,
                client = r.Client,
                method = r.HttpMethod,
                route = r.Endpoint,
                status = r.StatusCode,
                duration_ms = r.DurationMs
            })
        });
    }

    /// <summary>
    /// For the EZOFIS MCP server, with an MCP key: who is connected (person, organization, key), the toolsets the
    /// organization allows and the person chose, and the person's coarse permissions.
    /// </summary>
    [HttpGet("session")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> Session(
        [FromServices] IAgentBuilderAuthorizer agentBuilder,
        CancellationToken ct)
    {
        if (McpCallContext.From(HttpContext) is not { } call
            || HttpContext.Items[PlaygroundApiKeyMiddleware.PassItemKey] is not PlaygroundKeyPass pass)
            return McpKeyRequired();
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;

        var (settings, _) = await _settings.GetAsync(tenant!.Id, tenant.Connection, ct);
        var chosen = await _settings.GetMyToolsetsAsync(tenant.Id, tenant.Connection, tenant.Email, ct);
        var categories = await McpStore.GetCategoriesAsync(tenant.Connection, tenant.Email, ct);
        var organization = await _settings.OrganizationAsync(tenant.Id, ct);
        var agentPermissions = await agentBuilder.GetPermissionsAsync(ct);
        var readOnly = call.Scope == PlaygroundKeyScope.McpRead || settings.ReadOnlyKeys;

        return Ok(new
        {
            person = new { name = PersonName(), email = tenant.Email },
            organization = new { id = tenant.Id, name = organization.Name, environment = organization.Environment },
            key = new
            {
                scope = call.Scope,
                read_only = readOnly,
                hint = call.KeyHint,
                expires_at = pass.Key.ExpiresAtUtc
            },
            client = call.Client,
            // Set for browser sign-in (OAuth) only: stays the same when the access token is refreshed.
            connection_id = OAuthTokenGate.IsConnection(pass) ? pass.Key.Id : (Guid?)null,
            toolsets = new
            {
                all = McpToolsets.All,
                allowed = settings.ToolsetsAllowed,
                chosen = chosen.Where(settings.ToolsetsAllowed.Contains).ToList(),
                defaults = McpToolsets.Defaults
            },
            permissions = new
            {
                is_admin = User.IsInRole("Admin"),
                categories,
                agent_builder_actions = agentPermissions.Actions.Order(StringComparer.Ordinal).ToList()
            },
            features = new
            {
                agent_builder = categories.Contains("agent-builder"),
                sandbox = organization.Environment == TenantEnvironment.Sandbox
            }
        });
    }

    /// <summary>For the EZOFIS MCP server, with an MCP key: the toolsets the person chose (defaults: account, agents).</summary>
    [HttpGet("me/toolsets")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> GetMyToolsets(CancellationToken ct)
    {
        if (McpCallContext.From(HttpContext) is null)
            return McpKeyRequired();
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        return Ok(new { toolsets = await _settings.GetMyToolsetsAsync(tenant!.Id, tenant.Connection, tenant.Email, ct) });
    }

    /// <summary>For the EZOFIS MCP server, with an MCP key: store the toolsets the person chose (all MCP connections of this person).</summary>
    [HttpPut("me/toolsets")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> PutMyToolsets([FromBody] McpToolsetsRequest? request, CancellationToken ct)
    {
        if (McpCallContext.From(HttpContext) is null)
            return McpKeyRequired();
        var (tenant, denied) = await TenantAsync(ct);
        if (denied is not null)
            return denied;
        var problem = await _settings.SetMyToolsetsAsync(tenant!.Id, tenant.Connection, tenant.Email, request?.Toolsets, ct);
        if (problem is not null)
            return Problem(problem);
        return Ok(new { toolsets = await _settings.GetMyToolsetsAsync(tenant.Id, tenant.Connection, tenant.Email, ct) });
    }

    /// <summary>
    /// Connected apps go with the keys. Tried even while OAuth is off, so they do not come back when it is switched on;
    /// then a failure (no tables yet) changes nothing.
    /// </summary>
    private async Task<int> RevokeConnectionsAsync(Guid tenantId, Guid? id, CancellationToken ct)
    {
        var oauth = HttpContext.RequestServices.GetRequiredService<OAuthService>();
        try
        {
            return await oauth.RevokeConnectionsAsync(tenantId, null, id, "admin", ct);
        }
        catch (Exception ex) when (!oauth.Enabled && ex is not OperationCanceledException)
        {
            return 0;
        }
    }

    private async Task<object> SettingsViewAsync(McpTenant tenant, CancellationToken ct)
    {
        var (settings, roles) = await _settings.GetAsync(tenant.Id, tenant.Connection, ct);
        return new
        {
            enabled = settings.Enabled,
            platform_enabled = _settings.PlatformEnabled,
            acknowledged_by = settings.AcknowledgedByName ?? settings.AcknowledgedByEmail,
            acknowledged_at = settings.AcknowledgedAtUtc,
            roles = roles.Select(r => new { id = r.Id, name = r.Name, allowed = r.Allowed }),
            toolsets = McpToolsets.All,
            toolsets_allowed = settings.ToolsetsAllowed,
            read_only_keys = settings.ReadOnlyKeys,
            key_max_days = _settings.KeyMaxDays
        };
    }

    private IActionResult McpKeyRequired() =>
        StatusCode(StatusCodes.Status403Forbidden, new { error = "mcp_key_required", message = "This route is for the EZOFIS MCP server, with an MCP key." });

    private ObjectResult Problem(McpProblem problem) =>
        StatusCode(problem.Status, new { error = problem.Error, message = problem.Message });

    private string Email() => (User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? "").Trim();

    private string PersonName()
    {
        var name = User.FindFirstValue("name") ?? User.FindFirstValue(ClaimTypes.Name);
        return string.IsNullOrWhiteSpace(name) ? Email() : name.Trim();
    }

    private sealed record McpTenant(Guid Id, string Connection, string Email);

    private async Task<(McpTenant? Tenant, IActionResult? Denied)> TenantAsync(CancellationToken ct)
    {
        var email = Email();
        if (email.Length == 0)
            return (null, StatusCode(StatusCodes.Status403Forbidden, new { error = "forbidden", message = "The sign-in has no email." }));

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null || tenantId.Value == Guid.Empty)
            return (null, BadRequest(new { error = "invalid", message = "X-Tenant-Id header is required." }));

        var connection = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connection))
            connection = await _connectionResolver.GetConnectionStringAsync(tenantId.Value, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return (null, BadRequest(new { error = "invalid", message = "Organization database could not be resolved." }));

        return (new McpTenant(tenantId.Value, connection, email), null);
    }
}

/// <summary>A change to the MCP settings. Leave a field out to keep it.</summary>
public sealed class McpSettingsRequest
{
    [JsonPropertyName("enabled")] public bool? Enabled { get; set; }

    /// <summary>Must be true to switch MCP on (the notice about data sent to AI providers).</summary>
    [JsonPropertyName("acknowledge_notice")] public bool? AcknowledgeNotice { get; set; }

    /// <summary>Ids of the roles that hold "Use MCP"; every other role loses it.</summary>
    [JsonPropertyName("roles")] public List<Guid>? Roles { get; set; }

    [JsonPropertyName("toolsets_allowed")] public List<string>? ToolsetsAllowed { get; set; }

    [JsonPropertyName("read_only_keys")] public bool? ReadOnlyKeys { get; set; }
}

public sealed class McpToolsetsRequest
{
    [JsonPropertyName("toolsets")] public List<string>? Toolsets { get; set; }
}
