using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Playground;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP keys (ezm_, scope mcp / mcp-read) in <see cref="PlaygroundApiKeyMiddleware"/>: attestation, platform and organization
/// switch, "Use MCP" permission, route catalogue instead of [PublicApi], read rules (incl. read-only POSTs), the
/// organization's toolsets, limits, blocked admin routes, Via items and usage rows. Playground (pg_) keys are unchanged.
/// </summary>
public class McpKeyMiddlewareTests
{
    // Fake keys and secret, built from parts so the secret scanner does not mistake them for real ones.
    private const string McpKey = "ezm_" + "0123456789abcdef" + "0123456789abcdef" + "01234567";
    private const string PgKey = "pg_" + "0123456789abcdef" + "0123456789abcdef";
    private const string Secret = "test-" + "server-secret";
    private static readonly Guid Tenant = Guid.Parse("33333333-3333-3333-3333-333333333333");

    // ---- happy path ----

    [Fact]
    public async Task An_attested_call_on_a_catalogue_route_becomes_the_owners_token_with_via_items()
    {
        var t = new Harness();
        var context = t.Context("GET", "/api/notifications", "api/notifications");
        context.Request.Headers[McpCallContext.ToolHeader] = "notifications_list";

        await t.Run(context);

        Assert.True(t.Next.Called);
        Assert.Equal("Bearer owner-token", t.Next.Authorization);
        Assert.Equal(Tenant.ToString(), t.Next.TenantHeader);
        Assert.False(t.Next.SawApiKeyHeader);
        Assert.False(t.Next.SawAttestation);
        Assert.Equal("mcp", context.Items[McpCallContext.ViaItem]);
        Assert.Equal("claude-code", context.Items[McpCallContext.ClientItem]);
        Assert.Equal(PlaygroundApiKeys.Hint(McpKey), context.Items[McpCallContext.KeyHintItem]);
        var call = McpCallContext.From(context)!;
        Assert.Equal(("notifications_list", "account", "read"), (call.Route.Tool, call.Route.Toolset, call.Route.Safety));
        Assert.Equal("via MCP (claude-code, key " + PlaygroundApiKeys.Hint(McpKey) + ")", call.Describe());

        var row = Assert.Single(t.Gate.Usage);
        Assert.Equal((200, "notifications_list", "claude-code"), (row.Status, row.Tool, row.Client));
    }

    [Fact]
    public async Task An_mcp_call_works_in_a_live_app_while_its_trial_is_open()
    {
        var now = DateTime.UtcNow;
        var t = new Harness { Plan = SaaSApp.Api.Services.Playground.PlaygroundPlanGate.Decide("live", "trial", now.AddDays(6), null, now) };
        var context = t.Context("GET", "/api/notifications", "api/notifications");
        context.Request.Headers[McpCallContext.ToolHeader] = "notifications_list";

        await t.Run(context);

        Assert.True(t.Next.Called);
        Assert.Equal("Bearer owner-token", t.Next.Authorization);
    }

    [Fact]
    public async Task An_mcp_call_is_refused_in_a_live_app_once_its_trial_ended()
    {
        var now = DateTime.UtcNow;
        var t = new Harness { Plan = SaaSApp.Api.Services.Playground.PlaygroundPlanGate.Decide("live", "trial", now.AddDays(-1), null, now) };
        var context = t.Context("GET", "/api/notifications", "api/notifications");
        context.Request.Headers[McpCallContext.ToolHeader] = "notifications_list";

        await t.Run(context);

        Assert.False(t.Next.Called);
        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
    }

    [Fact]
    public async Task Route_constraints_in_the_endpoint_template_still_match_the_catalogue()
    {
        var t = new Harness();
        var context = t.Context("PATCH", "/api/notifications/5f0c0000-0000-0000-0000-000000000001/read", "api/notifications/{id:guid}/read");

        await t.Run(context);

        Assert.True(t.Next.Called);
        Assert.Equal("notification_mark_read", McpCallContext.From(context)!.Route.Tool);
    }

    [Fact]
    public async Task The_mcp_server_routes_are_always_open_to_mcp_keys()
    {
        var t = new Harness { Access = Access(toolsets: []) , Scope = PlaygroundKeyScope.McpRead };

        await t.Run(t.Context("GET", "/api/mcp/session", "api/mcp/session"));
        Assert.True(t.Next.Called);

        var t2 = new Harness { Access = Access(toolsets: []), Scope = PlaygroundKeyScope.McpRead };
        await t2.Run(t2.Context("PUT", "/api/mcp/me/toolsets", "api/mcp/me/toolsets"));
        Assert.True(t2.Next.Called);
    }

    // ---- attestation ----

    [Fact]
    public async Task Without_the_attestation_the_key_is_refused_and_the_refusal_is_logged()
    {
        var t = new Harness();
        var context = t.Context("GET", "/api/notifications", "api/notifications", attest: false);

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_server_only");
        Assert.Equal(403, Assert.Single(t.Gate.Usage).Status);
    }

    [Theory]
    [InlineData("wrong-secret", 0, "GET", "/api/notifications")]       // not signed with our secret
    [InlineData(Secret, -121, "GET", "/api/notifications")]             // too old
    [InlineData(Secret, 121, "GET", "/api/notifications")]              // from the future
    [InlineData(Secret, 0, "POST", "/api/notifications")]               // signed for another method
    [InlineData(Secret, 0, "GET", "/api/me/tenants")]                   // signed for another path
    public async Task A_bad_attestation_is_refused(string secret, int skewSeconds, string signedMethod, string signedPath)
    {
        var t = new Harness();
        var context = t.Context("GET", "/api/notifications", "api/notifications", attest: false);
        context.Request.Headers[McpAttestation.HeaderName] = McpAttestation.Sign(
            secret, DateTimeOffset.UtcNow.ToUnixTimeSeconds() + skewSeconds, "claude-code", signedMethod, signedPath, PlaygroundApiKeys.Hash(McpKey));

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_server_only");
    }

    [Fact]
    public async Task An_attestation_for_another_key_is_refused()
    {
        var t = new Harness();
        var context = t.Context("GET", "/api/notifications", "api/notifications", attest: false);
        context.Request.Headers[McpAttestation.HeaderName] = McpAttestation.Sign(
            Secret, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), "claude-code", "GET", "/api/notifications", PlaygroundApiKeys.Hash(PgKey));

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_server_only");
    }

    [Fact]
    public async Task With_no_server_secret_configured_no_mcp_call_is_accepted()
    {
        var t = new Harness { Options = new McpOptions { Enabled = true, ServerSecret = "" } };
        var context = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_server_only");
    }

    [Fact]
    public void The_previous_secret_and_base64url_signatures_are_accepted_during_rotation()
    {
        var options = new McpOptions { ServerSecret = "new-secret", ServerSecretPrevious = Secret };
        var attestation = new McpAttestation(new StaticOptions(options));
        var ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var hash = PlaygroundApiKeys.Hash(McpKey);

        var hex = McpAttestation.Sign(Secret, ts, "codex", "GET", "/api/me/tenants", hash);
        Assert.Equal("codex", attestation.Verify(hex, "GET", ["/api/me/tenants"], hash));

        var sig = System.Security.Cryptography.HMACSHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes("new-secret"),
            System.Text.Encoding.UTF8.GetBytes(McpAttestation.Message(ts, "codex", "GET", "/api/me/tenants", hash)));
        var b64 = Convert.ToBase64String(sig).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        Assert.Equal("codex", attestation.Verify($"v1;ts={ts};client=codex;sig={b64}", "GET", ["/api/me/tenants"], hash));

        Assert.Null(attestation.Verify($"v1;ts={ts};client=bad;client;sig={b64}", "GET", ["/api/me/tenants"], hash));
        Assert.Null(attestation.Verify($"v2;ts={ts};client=codex;sig={b64}", "GET", ["/api/me/tenants"], hash));
    }

    // ---- switches and permission ----

    [Fact]
    public async Task The_platform_kill_switch_refuses_every_mcp_key()
    {
        var t = new Harness { Options = Options(enabled: false) };
        var context = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_disabled");
    }

    [Fact]
    public async Task An_organization_with_mcp_off_refuses_its_keys()
    {
        var t = new Harness { Access = Access(enabled: false) };
        var context = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_disabled");
    }

    [Fact]
    public async Task An_owner_without_use_mcp_is_refused()
    {
        var t = new Harness { Access = Access(permission: false) };
        var context = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(context);

        await AssertRefused(t, context, 403, "mcp_not_allowed");
    }

    // ---- allow-list ----

    [Fact]
    public async Task A_public_api_route_that_is_not_in_the_catalogue_is_refused()
    {
        var t = new Harness();
        var context = t.Context("POST", "/api/sandbox/switch", "api/sandbox/switch");

        await t.Run(context);

        await AssertRefused(t, context, 403, "not_in_mcp");
    }

    [Fact]
    public async Task An_unknown_path_is_refused_too()
    {
        var t = new Harness();
        var context = t.Context("GET", "/api/nothing-here", template: null);

        await t.Run(context);

        await AssertRefused(t, context, 403, "not_in_mcp");
    }

    [Fact]
    public async Task The_method_must_match_the_catalogue_entry()
    {
        var t = new Harness();
        var context = t.Context("POST", "/api/notifications", "api/notifications");

        await t.Run(context);

        await AssertRefused(t, context, 403, "not_in_mcp");
    }

    // ---- read rules ----

    [Fact]
    public async Task A_read_key_cannot_call_a_write_route()
    {
        var t = new Harness { Scope = PlaygroundKeyScope.McpRead };
        var context = t.Context("PATCH", "/api/notifications/1/read", "api/notifications/{id}/read");

        await t.Run(context);

        await AssertRefused(t, context, 403, "read_only_key");
    }

    [Fact]
    public async Task A_read_key_may_call_a_read_only_post()
    {
        var t = new Harness { Scope = PlaygroundKeyScope.McpRead };
        var context = t.Context("POST", "/api/repositories/storage-providers/test", "api/repositories/storage-providers/test");

        await t.Run(context);

        Assert.True(t.Next.Called);
    }

    [Fact]
    public async Task Read_only_keys_only_for_the_organization_makes_mcp_keys_read_only()
    {
        var t = new Harness { Access = Access(readOnlyKeys: true) };
        var context = t.Context("POST", "/api/support-tickets", "api/support-tickets");

        await t.Run(context);

        await AssertRefused(t, context, 403, "read_only_key");
    }

    // ---- toolsets ----

    [Fact]
    public async Task A_toolset_the_organization_switched_off_is_refused()
    {
        var t = new Harness { Access = Access(toolsets: ["account", "agents"]) };
        var context = t.Context("GET", "/api/repositories", "api/repositories");

        await t.Run(context);

        await AssertRefused(t, context, 403, "toolset_off_for_organization");
    }

    // ---- limits ----

    [Fact]
    public async Task The_per_key_limit_answers_429_with_retry_after()
    {
        var t = new Harness { Limiter = new McpRateLimiter(2, 100, 100, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1)) };
        await t.Run(t.Context("GET", "/api/notifications", "api/notifications"));
        await t.Run(t.Context("GET", "/api/notifications", "api/notifications"));
        var third = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(third);

        await AssertRefused(t, third, 429, "rate_limited");
        Assert.Equal("60", third.Response.Headers.RetryAfter.ToString());
    }

    [Fact]
    public async Task Job_status_polls_count_as_a_tenth()
    {
        var t = new Harness { Limiter = new McpRateLimiter(1, 100, 100, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1)) };
        for (var i = 0; i < 10; i++)
        {
            var poll = t.Context("GET", "/api/agent-builder/runs/1", "api/agent-builder/runs/{id}");
            await t.Run(poll);
            Assert.Equal(200, poll.Response.StatusCode);
        }

        var eleventh = t.Context("GET", "/api/agent-builder/runs/1", "api/agent-builder/runs/{id}");
        await t.Run(eleventh);
        await AssertRefused(t, eleventh, 429, "rate_limited");
    }

    [Fact]
    public async Task The_organization_limit_covers_all_its_keys()
    {
        var t = new Harness { Limiter = new McpRateLimiter(100, 1, 100, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1)) };
        await t.Run(t.Context("GET", "/api/notifications", "api/notifications"));
        var second = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(second);

        await AssertRefused(t, second, 429, "tenant_mcp_limit");
    }

    [Fact]
    public async Task Destructive_calls_have_their_own_hourly_limit()
    {
        var t = new Harness { Limiter = new McpRateLimiter(100, 100, 1, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1)) };
        await t.Run(t.Context("DELETE", "/api/agent-builder/test-sets/1", "api/agent-builder/test-sets/{setId}"));
        var read = t.Context("GET", "/api/notifications", "api/notifications");
        await t.Run(read);
        Assert.Equal(200, read.Response.StatusCode); // other calls are not affected
        var second = t.Context("DELETE", "/api/agent-builder/test-sets/2", "api/agent-builder/test-sets/{setId}");

        await t.Run(second);

        await AssertRefused(t, second, 429, "destructive_limit");
    }

    // ---- blocked routes and pg keys ----

    [Theory]
    [InlineData("GET", "/api/mcp/settings")]
    [InlineData("PUT", "/api/mcp/settings")]
    [InlineData("GET", "/api/mcp/keys")]
    [InlineData("DELETE", "/api/mcp/keys/5f0c0000-0000-0000-0000-000000000001")]
    [InlineData("POST", "/api/mcp/keys/revoke-all")]
    [InlineData("GET", "/api/mcp/activity")]
    [InlineData("POST", "/api/playground/keys")]
    [InlineData("GET", "/api/admin/staff")]
    [InlineData("POST", "/api/auth/ezofis/login")]
    public async Task No_key_can_reach_the_mcp_admin_routes_key_creation_or_sign_in(string method, string path)
    {
        foreach (var key in new[] { McpKey, PgKey })
        {
            var t = new Harness { Key = key, Scope = key == McpKey ? PlaygroundKeyScope.Mcp : PlaygroundKeyScope.ReadWrite };
            var context = t.Context(method, path, path.TrimStart('/'));

            await t.Run(context);

            Assert.Equal(403, context.Response.StatusCode);
            Assert.False(t.Next.Called);
            Assert.Equal(0, t.Gate.Checks);
        }
    }

    [Fact]
    public async Task A_playground_key_never_uses_the_mcp_rules()
    {
        // A pg_ key with a valid-looking attestation on a catalogue route is still only allowed on public routes.
        var t = new Harness { Key = PgKey, Scope = PlaygroundKeyScope.ReadWrite };
        var context = t.Context("GET", "/api/notifications", "api/notifications");

        await t.Run(context);

        Assert.Equal(403, context.Response.StatusCode);
        Assert.Contains("public API", await ErrorOf(context));
        Assert.Null(McpCallContext.From(context));
    }

    // ---- keys ----

    [Fact]
    public void Mcp_keys_have_their_own_prefix_and_scopes()
    {
        var key = PlaygroundApiKeys.GenerateFor(PlaygroundKeyScope.Mcp);
        Assert.StartsWith("ezm_", key);
        Assert.Equal(44, key.Length);
        Assert.StartsWith("ezm_", PlaygroundApiKeys.GenerateFor("MCP-READ"));
        Assert.StartsWith("pg_", PlaygroundApiKeys.GenerateFor(PlaygroundKeyScope.ReadWrite));
        Assert.StartsWith("pg_", PlaygroundApiKeys.GenerateFor(null));

        Assert.Equal(PlaygroundKeyScope.McpRead, PlaygroundKeyScope.Normalize(" MCP-Read "));
        Assert.Equal(PlaygroundKeyScope.Mcp, PlaygroundKeyScope.Normalize("mcp"));
        Assert.Equal(PlaygroundKeyScope.Read, PlaygroundKeyScope.Normalize("mcp-admin"));
        Assert.False(PlaygroundKeyScope.IsMcp(PlaygroundKeyScope.ReadWrite));
        // The playground method rule never lets an MCP scope write (MCP keys never reach it anyway).
        Assert.False(PlaygroundKeyScope.Allows(PlaygroundKeyScope.Mcp, "POST"));
    }

    [Fact]
    public void Toolset_names_are_cleaned_and_checked()
    {
        Assert.Equal(["account", "documents"], McpToolsets.Clean(["Documents", "account", "account", "nope"]));
        Assert.Equal(["nope"], McpToolsets.Unknown(["documents", "NOPE"]));
        Assert.Equal(11, McpToolsets.All.Count);
    }

    // ---- helpers ----

    private static McpOptions Options(bool enabled = true) => new() { Enabled = enabled, ServerSecret = Secret };

    private static McpAccess Access(bool enabled = true, bool permission = true, bool readOnlyKeys = false, IReadOnlyList<string>? toolsets = null) =>
        new(enabled, permission, readOnlyKeys, toolsets ?? McpToolsets.All);

    private static async Task AssertRefused(Harness t, HttpContext context, int status, string error)
    {
        Assert.Equal(status, context.Response.StatusCode);
        Assert.Equal(error, await ErrorOf(context));
        Assert.False(t.Next.Called);
        Assert.False(string.IsNullOrEmpty(await MessageOf(context)));
        Assert.DoesNotContain(t.Key, await BodyOf(context));
    }

    private static async Task<string> BodyOf(HttpContext context)
    {
        context.Response.Body.Position = 0;
        return await new StreamReader(context.Response.Body).ReadToEndAsync();
    }

    private static async Task<string?> ErrorOf(HttpContext context) =>
        JsonDocument.Parse(await BodyOf(context)).RootElement.GetProperty("error").GetString();

    private static async Task<string?> MessageOf(HttpContext context) =>
        JsonDocument.Parse(await BodyOf(context)).RootElement.GetProperty("message").GetString();

    private sealed class Harness
    {
        public string Key { get; init; } = McpKey;
        public string Scope { get; init; } = PlaygroundKeyScope.Mcp;
        public McpOptions Options { get; init; } = McpKeyMiddlewareTests.Options();
        public McpAccess Access { get; init; } = McpKeyMiddlewareTests.Access();
        public McpRateLimiter Limiter { get; init; } = new(100, 1000, 100, TimeSpan.FromMinutes(1), TimeSpan.FromHours(1));
        public FakeGate Gate { get; } = new();
        public Next Next { get; private set; } = new();

        private static readonly McpRouteCatalog Catalog = McpRouteCatalog.LoadEmbedded();

        /// <summary>The organization's Sandbox/Live plan; a Sandbox unless a test says otherwise.</summary>
        public SaaSApp.Api.Services.Playground.PlaygroundKeyPlan Plan { get; set; } =
            SaaSApp.Api.Services.Playground.PlaygroundPlanGate.Decide("sandbox", "trial");

        public HttpContext Context(string method, string path, string? template, bool attest = true)
        {
            var context = new DefaultHttpContext();
            context.Request.Method = method;
            context.Request.Path = path;
            context.Response.Body = new MemoryStream();
            context.Request.Headers[PlaygroundApiKeys.HeaderName] = Key;
            if (attest)
            {
                context.Request.Headers[McpAttestation.HeaderName] = McpAttestation.Sign(
                    Secret, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), "claude-code", method, path, PlaygroundApiKeys.Hash(Key));
            }

            if (template is not null)
                context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask, RoutePatternFactory.Parse(template), 0, EndpointMetadataCollection.Empty, template));

            var options = new StaticOptions(Options);
            var services = new ServiceCollection();
            services.AddSingleton(new McpKeyRules(new McpAttestation(options), new FakeAccess(Access), Catalog, Limiter, options));
            services.AddSingleton<SaaSApp.Api.Services.Playground.IPlaygroundPlanGate>(new FixedPlan(Plan));
            context.RequestServices = services.BuildServiceProvider();
            return context;
        }

        public Task Run(HttpContext context)
        {
            Next = new Next();
            Gate.Result = new PlaygroundKeyCheck(new PlaygroundKeyPass(
                new PlaygroundApiKeyDto
                {
                    Id = Guid.NewGuid(), TenantId = Tenant, Email = "me@example.com", Scope = Scope, IsActive = true,
                    KeyHint = PlaygroundApiKeys.Hint(Key)
                },
                PlaygroundApiKeys.Hash(Key),
                "owner-token"), null);
            var middleware = new PlaygroundApiKeyMiddleware(Next.InvokeAsync, NullLogger<PlaygroundApiKeyMiddleware>.Instance);
            return middleware.InvokeAsync(context, Gate, new PlaygroundRateLimiter(100, TimeSpan.FromMinutes(1)));
        }
    }

    private sealed class StaticOptions(McpOptions value) : IOptionsMonitor<McpOptions>
    {
        public McpOptions CurrentValue => value;
        public McpOptions Get(string? name) => value;
        public IDisposable? OnChange(Action<McpOptions, string?> listener) => null;
    }

    private sealed class FakeAccess(McpAccess access) : IMcpAccessService
    {
        public Task<McpAccess> GetAsync(PlaygroundKeyPass pass, CancellationToken ct) => Task.FromResult(access);
        public void Invalidate(Guid tenantId) { }
    }

    private sealed class Next
    {
        public bool Called { get; private set; }
        public string? Authorization { get; private set; }
        public string? TenantHeader { get; private set; }
        public bool SawApiKeyHeader { get; private set; }
        public bool SawAttestation { get; private set; }

        public Task InvokeAsync(HttpContext context)
        {
            Called = true;
            Authorization = context.Request.Headers.Authorization.ToString();
            TenantHeader = context.Request.Headers[HttpTenantProvider.TenantIdHeaderName].ToString();
            SawApiKeyHeader = context.Request.Headers.ContainsKey(PlaygroundApiKeys.HeaderName);
            SawAttestation = context.Request.Headers.ContainsKey(McpAttestation.HeaderName);
            context.Response.StatusCode = StatusCodes.Status200OK;
            return Task.CompletedTask;
        }
    }

    private sealed class FakeGate : IPlaygroundKeyGate
    {
        public PlaygroundKeyCheck Result { get; set; } = PlaygroundKeyCheck.Fail("Invalid API key.");
        public int Checks { get; private set; }
        public List<(string Method, string Endpoint, int Status, string? Tool, string? Client)> Usage { get; } = new();

        public Task<PlaygroundKeyCheck> CheckAsync(string apiKey, CancellationToken cancellationToken = default)
        {
            Checks++;
            return Task.FromResult(Result);
        }

        public Task<T> InTenantAsync<T>(Guid tenantId, Func<IServiceProvider, string, Task<T>> work, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Not used by the middleware.");

        public Task RecordUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs, CancellationToken cancellationToken = default) =>
            RecordMcpUsageAsync(pass, method, endpoint, statusCode, durationMs, null, null, cancellationToken);

        public Task RecordMcpUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs,
            string? tool, string? client, CancellationToken cancellationToken = default)
        {
            Usage.Add((method, endpoint, statusCode, tool, client));
            return Task.CompletedTask;
        }
    }
}

/// <summary>A fixed Sandbox/Live plan for the harness.</summary>
internal sealed class FixedPlan(SaaSApp.Api.Services.Playground.PlaygroundKeyPlan plan) : SaaSApp.Api.Services.Playground.IPlaygroundPlanGate
{
    public Task<SaaSApp.Api.Services.Playground.PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
        Task.FromResult(plan);
}

/// <summary>A Sandbox: keys always allowed, so the MCP tests see only the MCP rules.</summary>
internal sealed class SandboxPlan : SaaSApp.Api.Services.Playground.IPlaygroundPlanGate
{
    public Task<SaaSApp.Api.Services.Playground.PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
        Task.FromResult(SaaSApp.Api.Services.Playground.PlaygroundPlanGate.Decide("sandbox", "trial"));
}
