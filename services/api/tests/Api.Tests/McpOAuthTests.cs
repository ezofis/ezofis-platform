using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Controllers.OAuth;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Api.Services.Playground;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Tests;

/// <summary>
/// OAuth browser sign-in for MCP (design 4.6): off by default, registration and redirect rules, PKCE, single-use codes,
/// rotating refresh tokens, revocation, the access token in the key middleware and the consent page's refusals.
/// </summary>
public class McpOAuthTests
{
    private const string Secret = "test-" + "server-secret";
    private const string Issuer = "https://app.example.com";
    private const string Resource = "https://mcp.example.com/mcp";
    private const string Redirect = "http://127.0.0.1:5173/callback";
    private const string Verifier = "verifier-0123456789-0123456789-0123456789-abc";
    private static readonly Guid Tenant = Guid.Parse("33333333-3333-3333-3333-333333333333");

    // ---- off by default ----

    [Fact]
    public void Oauth_is_off_unless_switched_on_and_fully_configured()
    {
        Assert.False(new OAuthOptions().Enabled);
        Assert.False(new OAuthOptions().Configured);
        Assert.False(new OAuthOptions { Enabled = true }.Configured);
        Assert.False(new OAuthOptions { Enabled = true, Issuer = "http://app.example.com", Resource = Resource }.Configured);
        Assert.False(new OAuthOptions { Enabled = true, Issuer = Issuer + "/path", Resource = Resource }.Configured);
        Assert.False(new OAuthOptions { Enabled = true, Issuer = Issuer, Resource = "mcp" }.Configured);
        Assert.True(new OAuthOptions { Enabled = true, Issuer = Issuer + "/", Resource = Resource }.Configured);
        Assert.False(new World { Options = { Enabled = false } }.Service.Enabled);
        Assert.False(new World { Mcp = { Enabled = false } }.Service.Enabled);
        Assert.True(new World().Service.Enabled);
    }

    [Fact]
    public async Task While_off_the_routes_answer_404_and_an_access_token_is_refused()
    {
        var w = new World();
        var tokens = await w.Connect();
        w.Options.Enabled = false;

        var controller = new OAuthController(w.Service, w.OptionsMonitor);
        Assert.IsType<NotFoundResult>(controller.Metadata());

        var call = await w.Call(tokens.AccessToken, "GET", "/api/notifications", "api/notifications");
        Assert.Equal(401, call.Status);
    }

    // ---- registration and redirect addresses ----

    [Theory]
    [InlineData("http://example.com/callback")]
    [InlineData("http://127.0.0.1.example.com/callback")]
    [InlineData("https://user@example.com/callback")]
    [InlineData("https://example.com/callback#x")]
    [InlineData("https://*.example.com/callback")]
    [InlineData("javascript:alert(1)")]
    [InlineData("cursor://anysphere/callback")]
    [InlineData("//example.com/callback")]
    [InlineData("https://example.com\\@evil.example.com/")]
    public async Task Unsafe_redirect_addresses_cannot_be_registered(string uri)
    {
        var result = await new World().Service.RegisterAsync("App", [uri], null, default);
        Assert.Equal("invalid_redirect_uri", result.Error!.Error);
    }

    [Fact]
    public async Task Only_public_clients_register_and_names_are_cleaned()
    {
        var w = new World();
        Assert.Equal("invalid_client_metadata", (await w.Service.RegisterAsync("App", [Redirect], "client_secret_post", default)).Error!.Error);
        var client = (await w.Service.RegisterAsync("<b>Claude‮ Code</b>", [Redirect], "none", default)).Value!;
        Assert.Equal("bClaude Codeb", client.Name);
        Assert.StartsWith("ezapp_", client.ClientId);
    }

    [Fact]
    public void Redirects_match_exactly_except_the_port_on_this_computer()
    {
        string[] registered = [Redirect, "https://tool.example.com/cb"];
        Assert.True(OAuthRules.RedirectMatches(registered, "http://127.0.0.1:61000/callback"));
        Assert.False(OAuthRules.RedirectMatches(registered, "http://127.0.0.1:61000/other"));
        Assert.False(OAuthRules.RedirectMatches(registered, "http://localhost:5173/callback"));
        Assert.True(OAuthRules.RedirectMatches(registered, "https://tool.example.com/cb"));
        Assert.False(OAuthRules.RedirectMatches(registered, "https://tool.example.com:444/cb"));
        Assert.False(OAuthRules.RedirectMatches(registered, "https://tool.example.com/cb?next=x"));
    }

    // ---- authorization request ----

    [Theory]
    [InlineData("client", "invalid_client")]
    [InlineData("redirect", "invalid_redirect_uri")]
    [InlineData("type", "unsupported_response_type")]
    [InlineData("plain", "invalid_request")]
    [InlineData("nochallenge", "invalid_request")]
    [InlineData("resource", "invalid_target")]
    [InlineData("noresource", "invalid_target")]
    public async Task A_bad_authorization_request_is_refused(string broken, string error)
    {
        var w = new World();
        var request = await w.Request();
        request = broken switch
        {
            "client" => request with { ClientId = "ezapp_unknown" },
            "redirect" => request with { RedirectUri = "https://evil.example.com/cb" },
            "type" => request with { ResponseType = "token" },
            "plain" => request with { CodeChallengeMethod = "plain" },
            "nochallenge" => request with { CodeChallenge = null },
            "resource" => request with { Resource = "https://other.example.com/mcp" },
            _ => request with { Resource = null }
        };

        var result = await w.Service.ValidateAsync(request, default);

        Assert.Null(result.Value);
        Assert.Equal(error, result.Error!.Error);
    }

    [Fact]
    public async Task Consent_needs_the_notice_an_asked_for_scope_and_the_mcp_rules()
    {
        var w = new World();
        var readOnly = (await w.Service.ValidateAsync(await w.Request(scope: "mcp-read"), default)).Value!;
        Assert.Equal(["mcp-read"], readOnly.Scopes);

        Assert.Equal("invalid_scope", (await w.Approve(readOnly, "mcp")).Error!.Error);
        Assert.Equal("notice_not_acknowledged", (await w.Approve(readOnly, "mcp-read", acknowledged: false)).Error!.Error);
        w.People.Problem = new McpProblem(403, "mcp_not_allowed", "No.");
        Assert.Equal("mcp_not_allowed", (await w.Approve(readOnly, "mcp-read")).Error!.Error);
        Assert.Empty(w.Store.Codes);

        Assert.Contains("error=access_denied", w.Service.DenyRedirect(readOnly));
    }

    [Fact]
    public async Task Approval_returns_code_state_and_issuer_and_stores_only_hashes()
    {
        var w = new World();
        var (redirect, code, _) = await w.Authorize();

        Assert.StartsWith(Redirect + "?code=ezc_", redirect);
        Assert.Contains("state=xyz", redirect);
        Assert.Contains("iss=https%3A%2F%2Fapp.example.com", redirect);
        Assert.Equal(OAuthRules.Hash(code), Assert.Single(w.Store.Codes).Value.Code.CodeHash);
    }

    // ---- code exchange ----

    [Theory]
    [InlineData("verifier")]
    [InlineData("noverifier")]
    [InlineData("client")]
    [InlineData("redirect")]
    [InlineData("expired")]
    [InlineData("permission")]
    [InlineData("user")]
    public async Task A_code_is_refused_and_used_up_when_anything_is_wrong(string broken)
    {
        var w = new World();
        var (_, code, client) = await w.Authorize();
        var good = new OAuthTokenRequest("authorization_code", client, code, Redirect, Verifier, null, Resource);
        var bad = broken switch
        {
            "verifier" => good with { CodeVerifier = Verifier + "x" },
            "noverifier" => good with { CodeVerifier = null },
            "client" => good with { ClientId = "ezapp_other" },
            "redirect" => good with { RedirectUri = "http://127.0.0.1:1/callback" },
            _ => good
        };
        if (broken == "expired") w.Clock.Now = w.Clock.Now.AddMinutes(3);
        if (broken == "permission") w.People.Problem = new McpProblem(403, "mcp_disabled", "Off.");
        if (broken == "user") w.People.CanSignIn = false;

        Assert.Equal("invalid_grant", (await w.Service.TokenAsync(bad, default)).Error!.Error);
        Assert.Empty(w.Store.Grants);

        w.People.Problem = null;
        w.People.CanSignIn = true;
        Assert.Equal("invalid_grant", (await w.Service.TokenAsync(good, default)).Error!.Error);
    }

    [Fact]
    public async Task Using_a_code_twice_revokes_the_connection_it_made()
    {
        var w = new World();
        var (_, code, client) = await w.Authorize();
        var request = new OAuthTokenRequest("authorization_code", client, code, Redirect, Verifier, null, null);
        var tokens = (await w.Service.TokenAsync(request, default)).Value!;
        Assert.Equal(200, (await w.Call(tokens.AccessToken)).Status);

        Assert.Equal("invalid_grant", (await w.Service.TokenAsync(request, default)).Error!.Error);

        Assert.Equal(401, (await w.Call(tokens.AccessToken)).Status);
    }

    [Fact]
    public async Task Tokens_are_opaque_short_lived_and_stored_as_hashes()
    {
        var w = new World();
        var tokens = await w.Connect();

        Assert.StartsWith("ezo_", tokens.AccessToken);
        Assert.StartsWith("ezr_", tokens.RefreshToken);
        Assert.DoesNotContain('.', tokens.AccessToken); // not a JWT: never a sign-in token
        Assert.InRange(tokens.ExpiresIn, 3590, 3600);
        var row = Assert.Single(w.Store.Grants.Values);
        Assert.Equal(OAuthRules.Hash(tokens.AccessToken), row.Access);
        Assert.Equal(OAuthRules.Hash(tokens.RefreshToken), row.Refresh);
        Assert.Equal(30, (row.Grant.ExpiresAtUtc - row.Grant.CreatedAtUtc).Days);
    }

    // ---- refresh and revocation ----

    [Fact]
    public async Task Refresh_rotates_both_tokens_without_extending_the_connection()
    {
        var w = new World();
        var first = await w.Connect();
        var ends = w.Store.Grants.Values.Single().Grant.ExpiresAtUtc;
        Assert.Equal(200, (await w.Call(first.AccessToken)).Status);

        var second = (await w.Refresh(first)).Value!;

        Assert.NotEqual(first.AccessToken, second.AccessToken);
        Assert.NotEqual(first.RefreshToken, second.RefreshToken);
        Assert.Equal(ends, w.Store.Grants.Values.Single().Grant.ExpiresAtUtc);
        Assert.Equal(401, (await w.Call(first.AccessToken)).Status);
        Assert.Equal(200, (await w.Call(second.AccessToken)).Status);
    }

    [Fact]
    public async Task Reusing_a_refresh_token_revokes_the_connection()
    {
        var w = new World();
        var first = await w.Connect();
        var second = (await w.Refresh(first)).Value!;

        Assert.Equal("invalid_grant", (await w.Refresh(first)).Error!.Error);

        Assert.Equal("invalid_grant", (await w.Refresh(second)).Error!.Error);
        Assert.Equal(401, (await w.Call(second.AccessToken)).Status);
    }

    [Fact]
    public async Task Refresh_is_refused_for_another_client_after_expiry_or_when_the_person_may_not_use_mcp()
    {
        var w = new World();
        var tokens = await w.Connect();
        Assert.Equal("invalid_grant", (await w.Service.TokenAsync(
            new OAuthTokenRequest("refresh_token", "ezapp_other", null, null, null, tokens.RefreshToken, null), default)).Error!.Error);
        Assert.Equal("invalid_target", (await w.Service.TokenAsync(
            new OAuthTokenRequest("refresh_token", w.ClientId, null, null, null, tokens.RefreshToken, "https://other.example.com/mcp"), default)).Error!.Error);

        w.People.Problem = new McpProblem(403, "mcp_disabled", "Off.");
        Assert.Equal("invalid_grant", (await w.Refresh(tokens)).Error!.Error);
        w.People.Problem = null;
        Assert.NotNull((await w.Refresh(tokens)).Value); // not revoked: switching back on restores it

        var w2 = new World();
        var old = await w2.Connect();
        w2.Clock.Now = w2.Clock.Now.AddDays(31);
        Assert.Equal("invalid_grant", (await w2.Refresh(old)).Error!.Error);
    }

    [Fact]
    public async Task Password_and_client_credentials_grants_do_not_exist()
    {
        var w = new World();
        foreach (var type in new[] { "password", "client_credentials", null })
        {
            var result = await w.Service.TokenAsync(new OAuthTokenRequest(type, "x", null, null, null, null, null), default);
            Assert.Equal("unsupported_grant_type", result.Error!.Error);
        }
    }

    [Fact]
    public async Task Revoking_from_connected_apps_or_by_the_client_stops_the_token()
    {
        var w = new World();
        var tokens = await w.Connect();
        var id = w.Store.Grants.Keys.Single();
        Assert.Equal(200, (await w.Call(tokens.AccessToken)).Status);

        // Someone else in the organization, or another organization, cannot.
        Assert.Equal(0, await w.Service.RevokeConnectionsAsync(Tenant, "other@example.com", id, "person", default));
        Assert.Equal(0, await w.Service.RevokeConnectionsAsync(Guid.NewGuid(), null, id, "admin", default));
        await w.Service.RevokeTokenAsync(tokens.RefreshToken, "ezapp_other", default);
        Assert.Equal(200, (await w.Call(tokens.AccessToken)).Status);

        Assert.Equal(1, await w.Service.RevokeConnectionsAsync(Tenant, "ME@example.com", id, "person", default));
        Assert.Equal(401, (await w.Call(tokens.AccessToken)).Status);
        Assert.Equal("invalid_grant", (await w.Refresh(tokens)).Error!.Error);

        var again = await w.Connect();
        await w.Service.RevokeTokenAsync(again.AccessToken, w.ClientId, default);
        Assert.Equal(401, (await w.Call(again.AccessToken)).Status);
    }

    // ---- the key middleware ----

    [Fact]
    public async Task An_attested_access_token_becomes_the_owners_sign_in_with_the_mcp_rules()
    {
        var w = new World();
        var tokens = await w.Connect();

        var call = await w.Call(tokens.AccessToken);

        Assert.Equal(200, call.Status);
        Assert.Equal("Bearer owner-token", call.Authorization);
        Assert.Equal(Tenant.ToString(), call.TenantHeader);
        Assert.False(call.SawToken);
        var context = McpCallContext.From(call.Context)!;
        Assert.StartsWith("app-", context.KeyHint);
        Assert.DoesNotContain(tokens.AccessToken[^4..], context.KeyHint);
    }

    [Fact]
    public async Task An_access_token_works_only_through_the_mcp_server_and_only_in_its_own_header()
    {
        var w = new World();
        var tokens = await w.Connect();

        var unattested = await w.Call(tokens.AccessToken, attest: false);
        Assert.Equal((403, "mcp_server_only"), (unattested.Status, unattested.Error));

        var both = await w.Call(tokens.AccessToken, extra: ("Authorization", "Bearer something"));
        Assert.Equal(400, both.Status);
        var withKey = await w.Call(tokens.AccessToken, extra: (PlaygroundApiKeys.HeaderName, "pg_x"));
        Assert.Equal(400, withKey.Status);

        Assert.Equal(401, (await w.Call("ezo_" + new string('0', 64))).Status);
        Assert.Equal(401, (await w.Call(tokens.RefreshToken)).Status);
    }

    [Theory]
    [InlineData("POST", "/api/oauth/consent")]
    [InlineData("GET", "/api/oauth/connections")]
    [InlineData("GET", "/api/mcp/keys")]
    [InlineData("POST", "/api/playground/keys")]
    [InlineData("POST", "/api/auth/ezofis/login")]
    public async Task A_connected_app_or_key_can_never_widen_its_own_access(string method, string path)
    {
        var w = new World();
        var tokens = await w.Connect();

        var call = await w.Call(tokens.AccessToken, method, path, path.TrimStart('/'));

        Assert.Equal(403, call.Status);
        Assert.False(call.Reached);
        Assert.True(PlaygroundApiKeyMiddleware.IsBlocked(path, method));
    }

    [Fact]
    public async Task The_switches_permission_read_scope_and_catalogue_apply_to_connected_apps()
    {
        var w = new World();
        var tokens = await w.Connect(scope: "mcp-read");

        Assert.Equal("read_only_key", (await w.Call(tokens.AccessToken, "PATCH", "/api/notifications/1/read", "api/notifications/{id}/read")).Error);
        Assert.Equal("not_in_mcp", (await w.Call(tokens.AccessToken, "POST", "/api/sandbox/switch", "api/sandbox/switch")).Error);
        w.Access = new McpAccess(true, false, false, McpToolsets.All);
        Assert.Equal("mcp_not_allowed", (await w.Call(tokens.AccessToken)).Error);
        w.Access = new McpAccess(false, true, false, McpToolsets.All);
        Assert.Equal("mcp_disabled", (await w.Call(tokens.AccessToken)).Error);
    }

    [Fact]
    public async Task An_expired_access_token_or_a_changed_resource_is_refused()
    {
        var w = new World();
        var tokens = await w.Connect();
        w.Options.Resource = "https://mcp-other.example.com/mcp";
        Assert.Equal(401, (await w.Call(tokens.AccessToken)).Status);
        w.Options.Resource = Resource;

        var row = w.Store.Grants.Values.Single();
        row.Grant = row.Grant with { AccessExpiresAtUtc = DateTime.UtcNow.AddSeconds(-1) };
        Assert.Equal(401, (await w.Call(tokens.AccessToken)).Status);
    }

    [Fact]
    public async Task A_refresh_does_not_reset_the_hourly_destructive_limit()
    {
        var w = new World { Limiter = new McpRateLimiter(100, 100, 1, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1)) };
        var tokens = await w.Connect();
        const string path = "/api/agent-builder/test-sets/1";
        const string template = "api/agent-builder/test-sets/{setId}";
        Assert.Equal(200, (await w.Call(tokens.AccessToken, "DELETE", path, template)).Status);

        var next = (await w.Refresh(tokens)).Value!;

        Assert.Equal("destructive_limit", (await w.Call(next.AccessToken, "DELETE", path, template)).Error);
    }

    // ---- the consent controller ----

    [Theory]
    [InlineData("ExternalUser", true, false)] // portal or guest visitor, same email as a real user
    [InlineData("TenantUser", false, false)]  // another organization in the header
    [InlineData("TenantUser", true, true)]    // a key request
    public async Task Only_a_normal_sign_in_can_consent_or_manage_connections(string role, bool sameTenant, bool keyRequest)
    {
        var w = new World();
        var http = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim("email", "me@example.com"), new Claim("tid", Tenant.ToString()), new Claim("role", role)], "test", "name", "role"))
        };
        if (keyRequest)
            http.Items[PlaygroundApiKeyMiddleware.PassItemKey] = new object();
        var controller = new OAuthConsentController(w.Service, null!, new FixedTenant(sameTenant ? Tenant : Guid.NewGuid()), null!, new SandboxPlan(), new NoPair())
        {
            ControllerContext = new ControllerContext { HttpContext = http }
        };
        var request = new OAuthConsentRequest { Decision = "approve", GrantedScope = "mcp", AcknowledgeNotice = true };

        foreach (var result in new[]
                 {
                     await controller.Decide(request, default),
                     await controller.Details(request, default),
                     await controller.Connections(default),
                     await controller.Disconnect(Guid.NewGuid(), default)
                 })
            Assert.Equal(403, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(w.Store.Codes);
    }

    [Fact]
    public async Task An_unpaid_live_app_cannot_be_allowed_and_says_why()
    {
        var w = new World();
        var request = await w.Request();
        var http = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim("email", "me@example.com"), new Claim("tid", Tenant.ToString())], "test", "name", "role"))
        };
        var controller = new OAuthConsentController(w.Service, null!, new FixedTenant(Tenant), null!, new UnpaidLivePlan(), new NoPair())
        {
            ControllerContext = new ControllerContext { HttpContext = http }
        };

        var refused = Assert.IsType<ObjectResult>(await controller.Decide(new OAuthConsentRequest
        {
            ResponseType = request.ResponseType, ClientId = request.ClientId, RedirectUri = request.RedirectUri,
            CodeChallenge = request.CodeChallenge, CodeChallengeMethod = request.CodeChallengeMethod,
            Resource = request.Resource, State = request.State,
            Decision = "approve", GrantedScope = "mcp-read", AcknowledgeNotice = true
        }, default));

        Assert.Equal(403, refused.StatusCode);
        Assert.Contains("paid plan", System.Text.Json.JsonSerializer.Serialize(refused.Value));
        Assert.Empty(w.Store.Codes);
    }

    private sealed class UnpaidLivePlan : SaaSApp.Api.Services.Playground.IPlaygroundPlanGate
    {
        public Task<SaaSApp.Api.Services.Playground.PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult(SaaSApp.Api.Services.Playground.PlaygroundPlanGate.Decide("live", "trial"));
    }

    [Fact]
    public void Registration_is_limited_per_source_and_in_total()
    {
        var w = new World { Options = { RegistrationsPerHourPerSource = 2, RegistrationsPerHour = 3 } };
        var limiter = new OAuthRegistrationLimiter(w.OptionsMonitor);
        Assert.True(limiter.TryAcquire("a"));
        Assert.True(limiter.TryAcquire("a"));
        Assert.False(limiter.TryAcquire("a"));
        Assert.True(limiter.TryAcquire("b"));
        Assert.False(limiter.TryAcquire("c"));
    }

    // ---- one organization per sign-in (#916) ----

    private static readonly Guid OtherTenant = Guid.Parse("44444444-4444-4444-4444-444444444444");

    private sealed class AnyResolver : ITenantConnectionStringResolver
    {
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>($"Host=localhost;Database={(tenantId == Tenant ? "own" : "other")}");
    }

    private static ClaimsPrincipal SignedIn() => new(new ClaimsIdentity(
        [new Claim("email", "me@example.com"), new Claim("tid", Tenant.ToString()), new Claim("role", "TenantUser")], "test", "name", "role"));

    /// <summary>Runs the real tenant middleware, as the pipeline does after sign-in.</summary>
    private static async Task<(bool Reached, Guid? Tenant, string? Connection)> ThroughTenantRules(HttpContext http)
    {
        http.Response.Body = new MemoryStream();
        http.SetEndpoint(new Endpoint(_ => Task.CompletedTask,
            new EndpointMetadataCollection(new Microsoft.AspNetCore.Authorization.AuthorizeAttribute()), "test"));
        var provider = new HttpTenantProvider(new HttpContextAccessor { HttpContext = http });
        var connection = new TenantConnectionProvider();
        var reached = false;
        await new TenantConnectionMiddleware(_ => { reached = true; return Task.CompletedTask; })
            .InvokeAsync(http, provider, new AnyResolver(), connection);
        return (reached, provider.GetTenantId(), connection.ConnectionString);
    }

    [Theory]
    [InlineData("44444444-4444-4444-4444-444444444444")]
    [InlineData("someone@example.com")]
    public async Task A_connected_app_cannot_choose_another_organization_with_the_header(string header)
    {
        var w = new World();
        var tokens = await w.Connect();

        var call = await w.Call(tokens.AccessToken, extra: (HttpTenantProvider.TenantIdHeaderName, header));

        Assert.Equal(Tenant.ToString(), call.TenantHeader);
        call.Context.User = SignedIn();
        var outcome = await ThroughTenantRules(call.Context);
        Assert.True(outcome.Reached);
        Assert.Equal(Tenant, outcome.Tenant);
        Assert.Contains("own", outcome.Connection);
    }

    [Fact]
    public async Task A_connected_app_cannot_name_another_organization_in_a_query_or_body()
    {
        var w = new World();
        var call = await w.Call((await w.Connect()).AccessToken);
        call.Context.User = SignedIn();
        var descriptor = new Microsoft.AspNetCore.Mvc.Abstractions.ActionDescriptor { EndpointMetadata = [] };
        var action = new ActionContext(call.Context, new Microsoft.AspNetCore.Routing.RouteData(), descriptor);
        var executing = new Microsoft.AspNetCore.Mvc.Filters.ActionExecutingContext(
            action, [], new Dictionary<string, object?> { ["tenantId"] = OtherTenant }, new object());

        await new SaaSApp.Api.Filters.TenantArgumentFilter(new HttpTenantProvider(new HttpContextAccessor { HttpContext = call.Context }))
            .OnActionExecutionAsync(executing, () => throw new InvalidOperationException("The action ran."));

        Assert.Equal(403, Assert.IsType<ObjectResult>(executing.Result).StatusCode);
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("33333333-3333-3333-3333-333333333333", true)]
    [InlineData("44444444-4444-4444-4444-444444444444", false)]
    public async Task Consent_works_only_in_the_organization_of_the_sign_in(string? header, bool allowed)
    {
        var w = new World();
        var request = await w.Request();
        var http = new DefaultHttpContext { User = SignedIn() };
        if (header is not null)
            http.Request.Headers[HttpTenantProvider.TenantIdHeaderName] = header;

        var outcome = await ThroughTenantRules(http);

        Assert.Equal(allowed, outcome.Reached);
        if (!allowed)
        {
            Assert.Equal(403, http.Response.StatusCode);
            return;
        }

        var controller = new OAuthConsentController(
            w.Service, null!, new HttpTenantProvider(new HttpContextAccessor { HttpContext = http }), null!, new SandboxPlan(), new NoPair())
        {
            ControllerContext = new ControllerContext { HttpContext = http }
        };
        Assert.IsType<OkObjectResult>(await controller.Decide(new OAuthConsentRequest
        {
            ResponseType = request.ResponseType, ClientId = request.ClientId, RedirectUri = request.RedirectUri,
            CodeChallenge = request.CodeChallenge, CodeChallengeMethod = request.CodeChallengeMethod,
            Resource = request.Resource, State = request.State,
            Decision = "approve", GrantedScope = "mcp-read", AcknowledgeNotice = true
        }, default));
        Assert.Equal(Tenant, Assert.Single(w.Store.Codes).Value.Code.TenantId);
        Assert.IsType<OkObjectResult>(await controller.Connections(default));
    }

    // ---- choosing the App or the Sandbox on the consent page ----

    private static readonly Guid PairedSandbox = Guid.Parse("55555555-5555-5555-5555-555555555555");

    private sealed class NoPair : IOAuthEnvironments
    {
        public Task<OAuthEnvironment?> PairedAsync(Guid tenantId, string email, CancellationToken ct) =>
            Task.FromResult<OAuthEnvironment?>(null);
    }

    private sealed class WithSandbox : IOAuthEnvironments
    {
        public Task<OAuthEnvironment?> PairedAsync(Guid tenantId, string email, CancellationToken ct) =>
            Task.FromResult<OAuthEnvironment?>(tenantId == Tenant && email == "me@example.com"
                ? new OAuthEnvironment(PairedSandbox, "Org - SB", "sandbox", "Host=localhost;Database=sandbox")
                : null);
    }

    /// <summary>Keys allowed everywhere except in the given organization.</summary>
    private sealed class BlockedIn(Guid blocked) : IPlaygroundPlanGate
    {
        public Task<PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult(PlaygroundPlanGate.Decide(tenantId == blocked ? "live" : "sandbox", "trial"));
    }

    private static async Task<(World World, IActionResult Result)> DecideWith(
        Guid? chosen, IOAuthEnvironments environments, IPlaygroundPlanGate? plans = null)
    {
        var w = new World();
        var request = await w.Request();
        var controller = new OAuthConsentController(
            w.Service, null!, new FixedTenant(Tenant), null!, plans ?? new SandboxPlan(), environments)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = SignedIn() } }
        };
        var result = await controller.Decide(new OAuthConsentRequest
        {
            ResponseType = request.ResponseType, ClientId = request.ClientId, RedirectUri = request.RedirectUri,
            CodeChallenge = request.CodeChallenge, CodeChallengeMethod = request.CodeChallengeMethod,
            Resource = request.Resource, State = request.State,
            Decision = "approve", GrantedScope = "mcp", AcknowledgeNotice = true, TenantId = chosen
        }, default);
        return (w, result);
    }

    [Fact]
    public async Task Choosing_the_paired_sandbox_connects_the_sandbox()
    {
        var (w, result) = await DecideWith(PairedSandbox, new WithSandbox());

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(PairedSandbox, Assert.Single(w.Store.Codes).Value.Code.TenantId);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("33333333-3333-3333-3333-333333333333")]
    public async Task No_choice_or_the_own_organization_connects_the_signed_in_one(string? chosen)
    {
        var (w, result) = await DecideWith(chosen is null ? null : Guid.Parse(chosen), new WithSandbox());

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Tenant, Assert.Single(w.Store.Codes).Value.Code.TenantId);
    }

    [Fact]
    public async Task Another_organization_cannot_be_chosen()
    {
        var (w, result) = await DecideWith(OtherTenant, new WithSandbox());

        Assert.Equal(403, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(w.Store.Codes);
    }

    [Fact]
    public async Task The_sandbox_cannot_be_chosen_when_the_person_is_not_in_it()
    {
        var (w, result) = await DecideWith(PairedSandbox, new NoPair());

        Assert.Equal(403, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(w.Store.Codes);
    }

    [Fact]
    public async Task The_plan_of_the_chosen_organization_decides()
    {
        // The signed-in App may not make keys; its Sandbox may.
        var (w, result) = await DecideWith(PairedSandbox, new WithSandbox(), new BlockedIn(Tenant));
        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(PairedSandbox, Assert.Single(w.Store.Codes).Value.Code.TenantId);

        // And the other way round.
        (w, result) = await DecideWith(PairedSandbox, new WithSandbox(), new BlockedIn(PairedSandbox));
        Assert.Equal(403, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(w.Store.Codes);
    }

    // ---- test world ----

    private sealed record CallResult(int Status, string? Error, bool Reached, string? Authorization, string? TenantHeader, bool SawToken, HttpContext Context);

    private sealed class World
    {
        public OAuthOptions Options { get; } = new() { Enabled = true, Issuer = Issuer, Resource = Resource };
        public McpOptions Mcp { get; } = new() { Enabled = true, ServerSecret = Secret };
        public McpAccess Access { get; set; } = new(true, true, false, McpToolsets.All);
        public McpRateLimiter Limiter { get; init; } = new(100, 1000, 100, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1));
        public MemoryStore Store { get; } = new();
        public FakePeople People { get; } = new();
        public Clock Clock { get; } = new();
        public string ClientId { get; private set; } = "";
        private readonly OAuthRevocations _revocations = new();
        private readonly MemoryCache _cache = new(new MemoryCacheOptions());

        public IOptionsMonitor<OAuthOptions> OptionsMonitor => new Monitor<OAuthOptions>(Options);

        public OAuthService Service => new(Store, People, _revocations, OptionsMonitor, new Monitor<McpOptions>(Mcp),
            NullLogger<OAuthService>.Instance, Clock);

        public async Task<OAuthAuthorizeRequest> Request(string? scope = null)
        {
            ClientId = (await Service.RegisterAsync("Claude Code", [Redirect], "none", default)).Value!.ClientId;
            return new OAuthAuthorizeRequest("code", ClientId, Redirect, OAuthRules.Challenge(Verifier), "S256", scope, Resource, "xyz");
        }

        public Task<OAuthResult<string>> Approve(OAuthAuthorization a, string scope, bool acknowledged = true) =>
            Service.ApproveAsync(a, Tenant, "me@example.com", scope, acknowledged, default);

        public async Task<(string Redirect, string Code, string ClientId)> Authorize(string scope = "mcp")
        {
            var checkedRequest = (await Service.ValidateAsync(await Request(), default)).Value!;
            var redirect = (await Approve(checkedRequest, scope)).Value!;
            var code = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(new Uri(redirect).Query)["code"].ToString();
            return (redirect, code, ClientId);
        }

        public async Task<OAuthTokens> Connect(string scope = "mcp")
        {
            var (_, code, client) = await Authorize(scope);
            return (await Service.TokenAsync(
                new OAuthTokenRequest("authorization_code", client, code, Redirect, Verifier, null, Resource), default)).Value!;
        }

        public Task<OAuthResult<OAuthTokens>> Refresh(OAuthTokens tokens) =>
            Service.TokenAsync(new OAuthTokenRequest("refresh_token", ClientId, null, null, null, tokens.RefreshToken, Resource), default);

        public async Task<CallResult> Call(
            string token, string method = "GET", string path = "/api/notifications", string template = "api/notifications",
            bool attest = true, (string Name, string Value)? extra = null)
        {
            var context = new DefaultHttpContext();
            context.Request.Method = method;
            context.Request.Path = path;
            context.Response.Body = new MemoryStream();
            context.Request.Headers[PlaygroundApiKeyMiddleware.AccessTokenHeader] = token;
            if (attest)
                context.Request.Headers[McpAttestation.HeaderName] = McpAttestation.Sign(
                    Secret, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), "claude-code", method, path, OAuthRules.Hash(token));
            if (extra is { } e)
                context.Request.Headers[e.Name] = e.Value;
            context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask, RoutePatternFactory.Parse(template), 0, EndpointMetadataCollection.Empty, template));

            var mcp = new Monitor<McpOptions>(Mcp);
            var services = new ServiceCollection();
            services.AddSingleton(new McpKeyRules(new McpAttestation(mcp), new FixedAccess(Access), McpRouteCatalog.LoadEmbedded(), Limiter, mcp));
            services.AddSingleton<IOAuthTokenGate>(new OAuthTokenGate(Service, Store, People, _revocations, _cache, OptionsMonitor));
            services.AddSingleton<SaaSApp.Api.Services.Playground.IPlaygroundPlanGate>(new SandboxPlan());
            context.RequestServices = services.BuildServiceProvider();

            var reached = false;
            string? authorization = null, tenant = null;
            var sawToken = false;
            var middleware = new PlaygroundApiKeyMiddleware(c =>
            {
                reached = true;
                authorization = c.Request.Headers.Authorization.ToString();
                tenant = c.Request.Headers[HttpTenantProvider.TenantIdHeaderName].ToString();
                sawToken = c.Request.Headers.ContainsKey(PlaygroundApiKeyMiddleware.AccessTokenHeader);
                c.Response.StatusCode = 200;
                return Task.CompletedTask;
            }, NullLogger<PlaygroundApiKeyMiddleware>.Instance);
            await middleware.InvokeAsync(context, new UsageOnlyGate(), new PlaygroundRateLimiter(100, TimeSpan.FromMinutes(1)));

            string? error = null;
            if (!reached)
            {
                context.Response.Body.Position = 0;
                error = JsonDocument.Parse(context.Response.Body).RootElement.GetProperty("error").GetString();
            }

            return new CallResult(context.Response.StatusCode, error, reached, authorization, tenant, sawToken, context);
        }
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Monitor<T>(T value) : IOptionsMonitor<T>
    {
        public T CurrentValue => value;
        public T Get(string? name) => value;
        public IDisposable? OnChange(Action<T, string?> listener) => null;
    }

    private sealed class FixedAccess(McpAccess access) : IMcpAccessService
    {
        public Task<McpAccess> GetAsync(PlaygroundKeyPass pass, CancellationToken ct) => Task.FromResult(access);
        public void Invalidate(Guid tenantId) { }
    }

    private sealed class FixedTenant(Guid id) : ITenantProvider
    {
        public Guid? GetTenantId() => id;
    }

    private sealed class FakePeople : IOAuthPeople
    {
        public McpProblem? Problem { get; set; }
        public bool CanSignIn { get; set; } = true;
        public Task<McpProblem?> CheckAsync(Guid tenantId, string email, string scope, CancellationToken ct) => Task.FromResult(Problem);
        public Task<string?> SignInTokenAsync(Guid tenantId, string email, CancellationToken ct) => Task.FromResult(CanSignIn ? "owner-token" : null);
    }

    private sealed class UsageOnlyGate : IPlaygroundKeyGate
    {
        public Task<PlaygroundKeyCheck> CheckAsync(string apiKey, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Connected apps are not keys.");
        public Task<T> InTenantAsync<T>(Guid tenantId, Func<IServiceProvider, string, Task<T>> work, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Not used.");
        public Task RecordUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
    }

    private sealed class MemoryStore : IOAuthStore
    {
        public sealed class Row
        {
            public required OAuthGrant Grant { get; set; }
            public required string Access { get; set; }
            public required string Refresh { get; set; }
            public bool Revoked { get; set; }
        }

        public sealed class CodeRow
        {
            public required OAuthCode Code { get; init; }
            public Guid? GrantId { get; set; }
        }

        private readonly Dictionary<string, OAuthClient> _clients = new();
        private readonly Dictionary<string, Guid> _used = new();
        public Dictionary<string, CodeRow> Codes { get; } = new();
        public Dictionary<Guid, Row> Grants { get; } = new();

        private IEnumerable<Row> Active => Grants.Values.Where(r => !r.Revoked);

        public Task AddClientAsync(OAuthClient client, CancellationToken ct) { _clients[client.ClientId] = client; return Task.CompletedTask; }
        public Task<OAuthClient?> GetClientAsync(string clientId, CancellationToken ct) => Task.FromResult(_clients.GetValueOrDefault(clientId));
        public Task AddCodeAsync(OAuthCode code, CancellationToken ct) { Codes[code.CodeHash] = new CodeRow { Code = code }; return Task.CompletedTask; }

        public Task<OAuthCodeTake> TakeCodeAsync(string codeHash, Guid newGrantId, CancellationToken ct)
        {
            if (!Codes.TryGetValue(codeHash, out var row))
                return Task.FromResult(new OAuthCodeTake(null, null));
            if (row.GrantId is { } used)
                return Task.FromResult(new OAuthCodeTake(null, used));
            row.GrantId = newGrantId;
            return Task.FromResult(new OAuthCodeTake(row.Code, null));
        }

        public Task AddGrantAsync(OAuthGrant grant, string accessHash, string refreshHash, CancellationToken ct)
        {
            foreach (var old in Active.Where(r => r.Grant.TenantId == grant.TenantId && r.Grant.ClientId == grant.ClientId && r.Grant.Email == grant.Email))
                old.Revoked = true;
            Grants[grant.Id] = new Row { Grant = grant, Access = accessHash, Refresh = refreshHash };
            return Task.CompletedTask;
        }

        public Task<OAuthGrant?> FindByAccessHashAsync(string accessHash, CancellationToken ct) =>
            Task.FromResult(Active.FirstOrDefault(r => r.Access == accessHash)?.Grant);
        public Task<OAuthGrant?> FindByRefreshHashAsync(string refreshHash, CancellationToken ct) =>
            Task.FromResult(Active.FirstOrDefault(r => r.Refresh == refreshHash)?.Grant);
        public Task<Guid?> FindByUsedRefreshHashAsync(string refreshHash, CancellationToken ct) =>
            Task.FromResult(_used.TryGetValue(refreshHash, out var id) ? id : (Guid?)null);

        public Task<bool> RotateAsync(Guid grantId, string oldRefreshHash, string accessHash, DateTime accessExpiresUtc, string refreshHash, CancellationToken ct)
        {
            var row = Active.FirstOrDefault(r => r.Grant.Id == grantId && r.Refresh == oldRefreshHash);
            if (row is null)
                return Task.FromResult(false);
            _used[oldRefreshHash] = grantId;
            (row.Access, row.Refresh) = (accessHash, refreshHash);
            row.Grant = row.Grant with { AccessExpiresAtUtc = accessExpiresUtc };
            return Task.FromResult(true);
        }

        public Task<bool> RevokeAsync(Guid grantId, string reason, CancellationToken ct)
        {
            if (!Grants.TryGetValue(grantId, out var row) || row.Revoked)
                return Task.FromResult(false);
            row.Revoked = true;
            return Task.FromResult(true);
        }

        public Task<IReadOnlyList<OAuthGrant>> ListAsync(Guid tenantId, string? email, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<OAuthGrant>>(Active.Select(r => r.Grant)
                .Where(g => g.TenantId == tenantId && (email is null || string.Equals(g.Email, email, StringComparison.OrdinalIgnoreCase)))
                .ToList());

        public Task TouchAsync(Guid grantId, CancellationToken ct) => Task.CompletedTask;
    }
}
