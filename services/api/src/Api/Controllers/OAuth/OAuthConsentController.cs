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
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Controllers.OAuth;

/// <summary>
/// The browser side of OAuth (design 4.6): the consent page and "Connected apps". A signed-in person only: keys and OAuth
/// tokens are blocked from <c>/api/oauth</c>, and portal or guest visitors are refused. The organization is the one the
/// person is signed in to, or its paired App or Sandbox when the person chooses that on the consent page.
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
    private readonly IOAuthEnvironments _environments;

    public OAuthConsentController(
        OAuthService oauth, McpSettingsService settings, ITenantProvider tenant, ITenantConnectionProvider connection,
        IPlaygroundPlanGate plans, IOAuthEnvironments environments)
    {
        _oauth = oauth;
        _settings = settings;
        _tenant = tenant;
        _connection = connection;
        _plans = plans;
        _environments = environments;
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
        var own = await OptionAsync(person.TenantId, connection, person.Email, authorization, ct);
        // The paired App or Sandbox, so the person chooses here instead of switching in EZOFIS first.
        var paired = await _environments.PairedAsync(person.TenantId, person.Email, ct) is { } p
            ? await OptionAsync(p.TenantId, p.Connection, person.Email, authorization, ct)
            : null;
        ConsentOption[] options = paired is null ? [own] : [own, paired];
        // Sandbox first when it can be used: it is the safe place to try an app.
        var preferred = options.FirstOrDefault(o => o.Environment == TenantEnvironment.Sandbox && o.Blocked is null) ?? own;
        var uri = new Uri(authorization.RedirectUri);

        return Ok(new
        {
            client_name = authorization.Client.Name,
            redirect_host = uri.Authority,
            redirect_is_local = uri.IsLoopback,
            // The signed-in organization, as before; environments has the choice.
            organization = own.Organization,
            // "live" or "sandbox": a Sandbox and its App can share one name, so the page names the environment too.
            environment = own.Environment,
            email = person.Email,
            scopes = own.Scopes,
            toolsets = own.Toolsets,
            blocked = own.Blocked,
            environments = options.Select(o => new
            {
                tenant_id = o.TenantId,
                organization = o.Organization,
                environment = o.Environment,
                scopes = o.Scopes,
                toolsets = o.Toolsets,
                blocked = o.Blocked
            }),
            default_tenant_id = preferred.TenantId
        });
    }

    private sealed record ConsentOption(
        Guid TenantId, string Organization, string Environment, IReadOnlyList<string> Scopes, IReadOnlyList<string> Toolsets,
        ConsentBlock? Blocked);

    private sealed record ConsentBlock(string Error, string Message);

    /// <summary>What one organization allows this person and this app.</summary>
    private async Task<ConsentOption> OptionAsync(
        Guid tenantId, string connection, string email, OAuthAuthorization authorization, CancellationToken ct)
    {
        var (settings, _) = await _settings.GetAsync(tenantId, connection, ct);
        var organization = await _settings.OrganizationAsync(tenantId, ct);
        // A connection the key rules would refuse on every call is refused here, where the person can read why.
        var plan = await _plans.GetAsync(tenantId, ct);
        // The lowest access decides whether the person may connect at all.
        var problem = await _settings.CheckKeyCreationAsync(tenantId, connection, email, PlaygroundKeyScope.McpRead, null, ct);
        var scopes = settings.ReadOnlyKeys
            ? authorization.Scopes.Where(s => s == PlaygroundKeyScope.McpRead).ToList()
            : authorization.Scopes;
        var blocked = !plan.KeysAllowed
            ? new ConsentBlock(PlaygroundKeyPlan.BlockedCode, plan.Blocked!)
            : problem is null ? null : new ConsentBlock(problem.Error, problem.Message);
        return new ConsentOption(tenantId, organization.Name, organization.Environment, scopes, settings.ToolsetsAllowed, blocked);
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
        // The organization of the sign-in, or its paired App or Sandbox when the person chose it. Nothing else.
        var tenantId = person.TenantId;
        if (request.TenantId is { } chosen && chosen != person.TenantId)
        {
            if (await _environments.PairedAsync(person.TenantId, person.Email, ct) is not { } paired || paired.TenantId != chosen)
                return Error(new OAuthError("invalid_request",
                    "You can connect only to this organization or its App or Sandbox.", StatusCodes.Status403Forbidden));
            tenantId = chosen;
        }
        var plan = await _plans.GetAsync(tenantId, ct);
        if (!plan.KeysAllowed)
            return Error(new OAuthError(PlaygroundKeyPlan.BlockedCode, plan.Blocked!, StatusCodes.Status403Forbidden));

        var approved = await _oauth.ApproveAsync(
            authorization, tenantId, person.Email, request.GrantedScope ?? "", request.AcknowledgeNotice == true, ct);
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

    /// <summary>The organization chosen on the page: the signed-in one (or empty) or its paired App or Sandbox.</summary>
    [JsonPropertyName("tenant_id")] public Guid? TenantId { get; set; }

    public OAuthAuthorizeRequest ToAuthorize() =>
        new(ResponseType, ClientId, RedirectUri, CodeChallenge, CodeChallengeMethod, Scope, Resource, State);
}
