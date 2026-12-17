using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Api.Services.Playground;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Security;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Controllers.OAuth;

/// <summary>
/// The browser side of OAuth (design 4.6): the consent page and "Connected apps". A signed-in person only: keys and OAuth
/// tokens are blocked from <c>/api/oauth</c>, and portal or guest visitors are refused. The organization is the one the
/// person is signed in to.
/// </summary>
[ApiController]
[Route("api/oauth")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class OAuthConsentController : ControllerBase
{
    private readonly OAuthService _oauth;
    private readonly McpSettingsService _settings;
    private readonly ITenantProvider _tenant;
    private readonly ITenantConnectionProvider _connection;
    private readonly IPlaygroundPlanGate _plans;

    public OAuthConsentController(
        OAuthService oauth, McpSettingsService settings, ITenantProvider tenant, ITenantConnectionProvider connection,
        IPlaygroundPlanGate plans)
    {
        _oauth = oauth;
        _settings = settings;
        _tenant = tenant;
        _connection = connection;
        _plans = plans;
    }

    /// <summary>What the consent page shows. Changes nothing.</summary>
    [HttpPost("consent/details")]
    public async Task<IActionResult> Details([FromBody] OAuthConsentRequest request, CancellationToken ct)
    {
        if (Person() is not { } person)
            return Refused();
        var checkedRequest = await _oauth.ValidateAsync(request.ToAuthorize(), ct);
        if (checkedRequest.Value is not { } authorization)
            return Error(checkedRequest.Error!);

        var connection = _connection.ConnectionString;
        if (string.IsNullOrWhiteSpace(connection))
            return Error(new OAuthError("invalid_request", "Organization database could not be resolved."));
        var (settings, _) = await _settings.GetAsync(person.TenantId, connection, ct);
        var organization = await _settings.OrganizationAsync(person.TenantId, ct);
        // A connection the key rules would refuse on every call is refused here, where the person can read why.
        var plan = await _plans.GetAsync(person.TenantId, ct);
        // The lowest access decides whether the person may connect at all.
        var problem = await _settings.CheckKeyCreationAsync(
            person.TenantId, connection, person.Email, PlaygroundKeyScope.McpRead, null, ct);
        var scopes = settings.ReadOnlyKeys
            ? authorization.Scopes.Where(s => s == PlaygroundKeyScope.McpRead).ToList()
            : authorization.Scopes;
        var uri = new Uri(authorization.RedirectUri);

        return Ok(new
        {
            client_name = authorization.Client.Name,
            redirect_host = uri.Authority,
            redirect_is_local = uri.IsLoopback,
            organization = organization.Name,
            // "live" or "sandbox": a Sandbox and its App can share one name, so the page names the environment too.
            environment = organization.Environment,
            email = person.Email,
            scopes,
            toolsets = settings.ToolsetsAllowed,
            blocked = !plan.KeysAllowed
                ? new { error = PlaygroundKeyPlan.BlockedCode, message = plan.Blocked! }
                : problem is null ? null : new { error = problem.Error, message = problem.Message }
        });
    }

    /// <summary>The person's decision. Answers the address to send the browser back to.</summary>
    [HttpPost("consent")]
    public async Task<IActionResult> Decide([FromBody] OAuthConsentRequest request, CancellationToken ct)
    {
        if (Person() is not { } person)
            return Refused();
        var checkedRequest = await _oauth.ValidateAsync(request.ToAuthorize(), ct);
        if (checkedRequest.Value is not { } authorization)
            return Error(checkedRequest.Error!);
        if (request.Decision != "approve")
            return Ok(new { redirect_url = _oauth.DenyRedirect(authorization) });
        var plan = await _plans.GetAsync(person.TenantId, ct);
        if (!plan.KeysAllowed)
            return Error(new OAuthError(PlaygroundKeyPlan.BlockedCode, plan.Blocked!, StatusCodes.Status403Forbidden));

        var approved = await _oauth.ApproveAsync(
            authorization, person.TenantId, person.Email, request.GrantedScope ?? "", request.AcknowledgeNotice == true, ct);
        if (approved.Value is not { } redirect)
            return Error(approved.Error!);
        Response.Headers.CacheControl = "no-store";
        return Ok(new { redirect_url = redirect });
    }

    /// <summary>The person's connected apps in this organization.</summary>
    [HttpGet("connections")]
    public async Task<IActionResult> Connections(CancellationToken ct)
    {
        if (Person() is not { } person)
            return Refused();
        var grants = await _oauth.ConnectionsAsync(person.TenantId, person.Email, ct);
        return Ok(new
        {
            connections = grants.Select(g => new
            {
                id = g.Id,
                name = g.ClientName,
                hint = g.Hint,
                scope = g.Scope,
                created_at = g.CreatedAtUtc,
                expires_at = g.ExpiresAtUtc,
                last_used_at = g.LastUsedAtUtc
            })
        });
    }

    /// <summary>Disconnect one of the person's own apps. It stops working within a minute.</summary>
    [HttpDelete("connections/{id:guid}")]
    public async Task<IActionResult> Disconnect(Guid id, CancellationToken ct)
    {
        if (Person() is not { } person)
            return Refused();
        return await _oauth.RevokeConnectionsAsync(person.TenantId, person.Email, id, "person", ct) > 0
            ? Ok(new { message = "App disconnected. It stops working within a minute." })
            : NotFound(new { error = "not_found", error_description = "Connected app not found." });
    }

    private sealed record Signed(Guid TenantId, string Email);

    /// <summary>
    /// The signed-in person, or null for anything that is not a normal sign-in: a key or token request, or a portal or
    /// guest token (role ExternalUser), which carries the same email as a real user but must not act as them.
    /// </summary>
    private Signed? Person()
    {
        if (!_oauth.Enabled
            || HttpContext.Items.ContainsKey(PlaygroundApiKeyMiddleware.PassItemKey)
            || User.IsInRole(SaaSApp.Users.Domain.Entities.User.RoleExternalUser))
            return null;
        var email = (User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? "").Trim();
        var tenantId = _tenant.GetTenantId();
        // The organization is the token's own; a different X-Tenant-Id header never picks another one.
        var claim = User.FindFirstValue("tid");
        if (email.Length == 0 || tenantId is not { } id || id == Guid.Empty || !Guid.TryParse(claim, out var tid) || tid != id)
            return null;
        return new Signed(id, email);
    }

    private IActionResult Refused() =>
        _oauth.Enabled
            ? StatusCode(StatusCodes.Status403Forbidden,
                new { error = "forbidden", error_description = "Sign in to EZOFIS with your own account to do this." })
            : NotFound();

    private ObjectResult Error(OAuthError error) =>
        StatusCode(error.Status, new { error = error.Error, error_description = error.Description });
}

public sealed class OAuthConsentRequest
{
    [JsonPropertyName("response_type")] public string? ResponseType { get; set; }
    [JsonPropertyName("client_id")] public string? ClientId { get; set; }
    [JsonPropertyName("redirect_uri")] public string? RedirectUri { get; set; }
    [JsonPropertyName("code_challenge")] public string? CodeChallenge { get; set; }
    [JsonPropertyName("code_challenge_method")] public string? CodeChallengeMethod { get; set; }
    [JsonPropertyName("scope")] public string? Scope { get; set; }
    [JsonPropertyName("resource")] public string? Resource { get; set; }
    [JsonPropertyName("state")] public string? State { get; set; }

    /// <summary><c>approve</c> or anything else for no.</summary>
    [JsonPropertyName("decision")] public string? Decision { get; set; }

    [JsonPropertyName("granted_scope")] public string? GrantedScope { get; set; }
    [JsonPropertyName("acknowledge_notice")] public bool? AcknowledgeNotice { get; set; }

    public OAuthAuthorizeRequest ToAuthorize() =>
        new(ResponseType, ClientId, RedirectUri, CodeChallenge, CodeChallengeMethod, Scope, Resource, State);
}
