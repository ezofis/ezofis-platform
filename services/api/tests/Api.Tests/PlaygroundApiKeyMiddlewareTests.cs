using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Swagger;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Tests;

/// <summary>
/// X-API-Key handling before sign-in: blocked paths, bad keys, read-only keys and the rate limit are refused;
/// a good key becomes the owner's Bearer token and its tenant, and every key call is logged.
/// </summary>
public class PlaygroundApiKeyMiddlewareTests
{
    // Fake test key, built from parts so the secret scanner does not mistake it for a real one.
    private const string Key = "pg_" + "0123456789abcdef" + "0123456789abcdef";
    private static readonly Guid Tenant = Guid.Parse("22222222-2222-2222-2222-222222222222");

    [Fact]
    public async Task Requests_without_a_key_pass_through_untouched()
    {
        var (gate, next, context) = Setup("GET", "/api/workflows", key: null);
        context.Request.Headers.Authorization = "Bearer user-token";

        await Run(gate, next, context);

        Assert.True(next.Called);
        Assert.Equal("Bearer user-token", context.Request.Headers.Authorization.ToString());
        Assert.Equal(0, gate.Checks);
    }

    [Fact]
    public async Task A_key_and_an_authorization_header_together_are_refused()
    {
        var (gate, next, context) = Setup("GET", "/api/workflows");
        context.Request.Headers.Authorization = "Bearer user-token";

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status400BadRequest, context.Response.StatusCode);
        Assert.False(next.Called);
    }

    [Theory]
    [InlineData("GET", "/api/auth/tenants")]
    [InlineData("POST", "/api/auth/ezofis/login")]
    [InlineData("GET", "/api/admin/staff")]
    [InlineData("GET", "/hangfire")]
    [InlineData("GET", "/swagger/v1/swagger.json")]
    [InlineData("POST", "/api/Signup")]
    [InlineData("POST", "/api/playground/keys")]
    [InlineData("POST", "/api/playground/keys/3f2a0000-0000-0000-0000-000000000001/rotate")]
    public async Task Keys_cannot_reach_sign_in_admin_or_key_creation(string method, string path)
    {
        var (gate, next, context) = Setup(method, path, scope: PlaygroundKeyScope.ReadWrite);

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.False(next.Called);
        Assert.Equal(0, gate.Checks);
    }

    [Theory]
    [InlineData("GET", "/api/playground/keys", false)]
    [InlineData("DELETE", "/api/playground/keys/1", false)]
    [InlineData("GET", "/api/workflows", false)]
    [InlineData("POST", "/api/authority", false)]
    public void Only_listed_paths_are_blocked(string method, string path, bool blocked)
    {
        Assert.Equal(blocked, PlaygroundApiKeyMiddleware.IsBlocked(path, method));
    }

    [Fact]
    public async Task An_unknown_key_is_refused_with_401()
    {
        var (gate, next, context) = Setup("GET", "/api/workflows");
        gate.Result = PlaygroundKeyCheck.Fail("Invalid API key.");

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status401Unauthorized, context.Response.StatusCode);
        Assert.Equal("Invalid API key.", await ErrorOf(context));
        Assert.False(next.Called);
    }

    [Fact]
    public async Task A_read_only_key_cannot_write_and_the_refusal_is_logged()
    {
        var (gate, next, context) = Setup("POST", "/api/workflows/1/start");

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.Contains("read-only", await ErrorOf(context));
        Assert.False(next.Called);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.Single(gate.Usage).Status);
    }

    [Fact]
    public async Task Too_many_calls_get_429_with_retry_after()
    {
        using var limiter = new PlaygroundRateLimiter(1, TimeSpan.FromMinutes(1));
        var (gate, next, first) = Setup("GET", "/api/workflows");
        await Run(gate, next, first, limiter);
        Assert.True(next.Called);

        var second = Context("GET", "/api/workflows", Key);
        var next2 = new Next();
        await Run(gate, next2, second, limiter);

        Assert.Equal(StatusCodes.Status429TooManyRequests, second.Response.StatusCode);
        Assert.Equal("60", second.Response.Headers.RetryAfter.ToString());
        Assert.False(next2.Called);
    }

    [Fact]
    public async Task A_good_key_becomes_the_owners_token_and_tenant()
    {
        var (gate, next, context) = Setup("GET", "/api/workflows");
        context.Request.Headers[HttpTenantProvider.TenantIdHeaderName] = Guid.NewGuid().ToString(); // someone else's tenant

        await Run(gate, next, context);

        Assert.True(next.Called);
        Assert.Equal("Bearer owner-token", next.Authorization);
        Assert.Equal(Tenant.ToString(), next.TenantHeader);
        Assert.False(next.SawApiKeyHeader);
        Assert.IsType<PlaygroundKeyPass>(context.Items[PlaygroundApiKeyMiddleware.PassItemKey]);
    }

    [Fact]
    public async Task Each_key_call_is_logged_with_the_final_status()
    {
        var (gate, next, context) = Setup("POST", "/api/workflows/1/start", scope: PlaygroundKeyScope.ReadWrite);
        next.Status = StatusCodes.Status201Created;

        await Run(gate, next, context);

        var row = Assert.Single(gate.Usage);
        Assert.Equal(("POST", "/api/workflows/1/start", StatusCodes.Status201Created), (row.Method, row.Endpoint, row.Status));
    }

    // ---- key check (gate) ----

    [Fact]
    public async Task Gate_refuses_unknown_and_expired_keys()
    {
        var keys = new FakeKeys();
        keys.Add("pg_expired", Tenant, "me@example.com", expiresAtUtc: DateTime.UtcNow.AddDays(-1));
        var gate = Gate(keys, new FakeAuth());

        Assert.Equal("Invalid API key.", (await gate.CheckAsync("pg_unknown")).Error);
        Assert.Contains("expired", (await gate.CheckAsync("pg_expired")).Error);
    }

    [Fact]
    public async Task Gate_issues_a_token_for_the_key_owner_in_the_keys_tenant()
    {
        var keys = new FakeKeys();
        keys.Add(Key, Tenant, "me@example.com", PlaygroundKeyScope.ReadWrite);
        var auth = new FakeAuth();
        var gate = Gate(keys, auth);

        var check = await gate.CheckAsync(Key);

        Assert.Null(check.Error);
        Assert.Equal("token-for-me@example.com", check.Pass!.AccessToken);
        Assert.Equal((Tenant, "me@example.com"), auth.Last);
        Assert.Equal(PlaygroundApiKeys.Hash(Key), check.Pass.KeyHash);
    }

    [Fact]
    public async Task Gate_refuses_a_key_whose_owner_can_no_longer_sign_in()
    {
        var keys = new FakeKeys();
        keys.Add(Key, Tenant, "gone@example.com");
        var gate = Gate(keys, new FakeAuth { Refuse = true });

        Assert.Equal("The owner of this API key can no longer sign in.", (await gate.CheckAsync(Key)).Error);
    }

    [Fact]
    public async Task Gate_caches_results_so_repeat_calls_skip_the_database()
    {
        var keys = new FakeKeys();
        keys.Add(Key, Tenant, "me@example.com");
        var gate = Gate(keys, new FakeAuth());

        await gate.CheckAsync(Key);
        var afterFirst = keys.Calls;
        await gate.CheckAsync(Key);
        await gate.CheckAsync("pg_unknown");
        var afterUnknown = keys.Calls;
        await gate.CheckAsync("pg_unknown");

        Assert.Equal(afterFirst + 1, afterUnknown); // the known key came from the cache; the unknown one was looked up once
        Assert.Equal(afterUnknown, keys.Calls);    // and the unknown one is cached too
    }

    [Fact]
    public async Task Gate_logs_usage_with_the_hint_never_the_key()
    {
        var keys = new FakeKeys();
        keys.Add(Key, Tenant, "me@example.com");
        var gate = Gate(keys, new FakeAuth());
        var pass = (await gate.CheckAsync(Key)).Pass!;

        await gate.RecordUsageAsync(pass, "GET", "/api/workflows", 200, 12);

        var row = Assert.Single(keys.Usage);
        Assert.Equal(PlaygroundApiKeys.Hint(Key), row.KeyHint);
        Assert.DoesNotContain(Key, JsonSerializer.Serialize(row));
    }

    [Fact]
    public async Task Keys_cannot_call_endpoints_that_are_not_public()
    {
        var (gate, next, context) = Setup("GET", "/api/workflow-sla", scope: PlaygroundKeyScope.ReadWrite);
        context.SetEndpoint(new Endpoint(null, new EndpointMetadataCollection(), "not public"));

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.Contains("public API", await ErrorOf(context));
        Assert.False(next.Called);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.Single(gate.Usage).Status);
    }

    [Fact]
    public async Task Keys_can_call_public_endpoints()
    {
        var (gate, next, context) = Setup("GET", "/api/workflows");
        context.SetEndpoint(new Endpoint(null, new EndpointMetadataCollection(new PublicApiAttribute()), "public"));

        await Run(gate, next, context);

        Assert.True(next.Called);
        Assert.Equal("Bearer owner-token", next.Authorization);
    }

    [Theory]
    [InlineData("/api/playground/keys", true)]   // the playground's own key endpoints
    [InlineData("/api/playground/usage", true)]
    [InlineData("/api/workflow-sla", false)]
    public void Only_public_and_playground_endpoints_are_open_to_keys(string path, bool open)
    {
        var endpoint = new Endpoint(null, new EndpointMetadataCollection(), "x");
        Assert.Equal(open, PlaygroundApiKeyMiddleware.IsPublicEndpoint(endpoint, path));
        // No matched endpoint: let it through so the caller gets the normal 404.
        Assert.True(PlaygroundApiKeyMiddleware.IsPublicEndpoint(null, path));
    }

    [Fact]
    public async Task Gate_sets_the_organization_and_database_inside_the_tenant_scope()
    {
        // Sign-in has no X-Tenant-Id header or token yet; the tenant query filters still need the organization (bug: API-002 on POST /api/playground/keys).
        var gate = Gate(new FakeKeys(), new FakeAuth());

        var (tenant, connection) = await gate.InTenantAsync(Tenant, (sp, _) => Task.FromResult((
            sp.GetRequiredService<ITenantProvider>().GetTenantId(),
            sp.GetRequiredService<ITenantConnectionProvider>().ConnectionString)));

        Assert.Equal(Tenant, tenant);
        Assert.Contains("example.invalid", connection);
    }

    // ---- Sandbox / Live ----

    [Theory]
    [InlineData("sandbox", "trial", true)]
    [InlineData("sandbox", "expired", true)]
    [InlineData("sandbox", "paid", true)]
    [InlineData("live", "paid", true)]
    [InlineData("live", "trial", false)]
    [InlineData("live", "expired", false)]
    [InlineData(null, null, false)]
    public void Without_an_open_trial_keys_work_in_a_sandbox_and_in_a_paid_live_app_only(string? environment, string? status, bool allowed)
    {
        var plan = PlaygroundPlanGate.Decide(environment, status);

        Assert.Equal(allowed, plan.KeysAllowed);
        Assert.Equal(allowed, plan.Blocked is null);
    }

    private static readonly DateTime Now = new(2026, 12, 15, 12, 0, 0, DateTimeKind.Utc);

    [Theory]
    [InlineData(1, false, true)]       // day 6 of the 7-day trial
    [InlineData(-1, false, false)]     // trial ended yesterday, not upgraded
    [InlineData(3, true, false)]       // locked early (e.g. by staff)
    public void A_live_app_may_use_keys_while_its_trial_is_open(int daysLeft, bool locked, bool allowed)
    {
        var plan = PlaygroundPlanGate.Decide("live", "trial", Now.AddDays(daysLeft), locked ? Now.AddHours(-1) : null, Now);

        Assert.Equal(allowed, plan.KeysAllowed);
        Assert.Equal(allowed ? null : PlaygroundKeyPlan.BlockedMessage, plan.Blocked);
    }

    [Fact]
    public void An_expired_live_app_stays_blocked_even_with_a_future_trial_date()
    {
        Assert.False(PlaygroundPlanGate.Decide("live", "expired", Now.AddDays(2), null, Now).KeysAllowed);
    }

    [Theory]
    [InlineData("trial")]
    [InlineData("expired")]
    public void An_older_app_made_before_the_trial_began_counts_as_upgraded(string status)
    {
        // E.g. a test tenant from September: unpaid, no trial end date, never on the 7-day trial.
        var plan = PlaygroundPlanGate.Decide("live", status, null, null, Now, olderApp: true);

        Assert.True(plan.KeysAllowed);
        Assert.Null(plan.Blocked);
    }

    [Fact]
    public void A_trial_without_an_end_date_is_not_counted_as_open()
    {
        Assert.False(PlaygroundPlanGate.Decide("live", "trial", null, null, Now).KeysAllowed);
    }

    [Fact]
    public async Task A_key_of_a_live_app_on_an_open_trial_works()
    {
        // MCP keys on an open trial: McpKeyMiddlewareTests.An_mcp_call_works_in_a_live_app_while_its_trial_is_open.
        var (gate, next, _) = Setup("GET", "/api/workflows");
        var plan = PlaygroundPlanGate.Decide("live", "trial", DateTime.UtcNow.AddDays(5), null, DateTime.UtcNow);
        var context = Context("GET", "/api/workflows", Key, plan);

        await Run(gate, next, context);

        Assert.True(next.Called);
    }

    [Theory]
    [InlineData(PlaygroundKeyScope.Read)]
    [InlineData(PlaygroundKeyScope.Mcp)]
    public async Task A_key_of_a_live_app_whose_trial_ended_is_refused(string scope)
    {
        var (gate, next, _) = Setup("GET", "/api/workflows", scope: scope);
        var plan = PlaygroundPlanGate.Decide("live", "trial", DateTime.UtcNow.AddDays(-1), null, DateTime.UtcNow);
        var context = Context("GET", "/api/workflows", Key, plan);

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.False(next.Called);
        context.Response.Body.Position = 0;
        using var doc = await JsonDocument.ParseAsync(context.Response.Body);
        Assert.Equal(PlaygroundKeyPlan.BlockedCode, doc.RootElement.GetProperty("code").GetString());
    }

    [Theory]
    [InlineData(PlaygroundKeyScope.Read)]
    [InlineData(PlaygroundKeyScope.Mcp)]
    public async Task A_key_of_an_unpaid_live_app_is_refused_and_logged(string scope)
    {
        var (gate, next, _) = Setup("GET", "/api/workflows", scope: scope);
        var context = Context("GET", "/api/workflows", Key, PlaygroundPlanGate.Decide("live", "trial"));

        await Run(gate, next, context);

        Assert.Equal(StatusCodes.Status403Forbidden, context.Response.StatusCode);
        Assert.False(next.Called);
        Assert.Single(gate.Usage);
        context.Response.Body.Position = 0;
        using var doc = await JsonDocument.ParseAsync(context.Response.Body);
        Assert.Equal(PlaygroundKeyPlan.BlockedCode, doc.RootElement.GetProperty("code").GetString());
    }

    [Fact]
    public async Task A_key_of_a_paid_live_app_works()
    {
        var (gate, next, _) = Setup("GET", "/api/workflows");
        var context = Context("GET", "/api/workflows", Key, PlaygroundPlanGate.Decide("live", "paid"));

        await Run(gate, next, context);

        Assert.True(next.Called);
    }

    // ---- helpers ----

    private sealed class FixedPlanGate(PlaygroundKeyPlan plan) : IPlaygroundPlanGate
    {
        public Task<PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) => Task.FromResult(plan);
    }

    private static (FakeGate Gate, Next Next, HttpContext Context) Setup(string method, string path, string? key = Key, string scope = PlaygroundKeyScope.Read)
    {
        var gate = new FakeGate
        {
            Result = new PlaygroundKeyCheck(new PlaygroundKeyPass(
                new PlaygroundApiKeyDto { Id = Guid.NewGuid(), TenantId = Tenant, Email = "me@example.com", Scope = scope, IsActive = true },
                PlaygroundApiKeys.Hash(Key),
                "owner-token"), null)
        };
        return (gate, new Next(), Context(method, path, key));
    }

    private static HttpContext Context(string method, string path, string? key, PlaygroundKeyPlan? plan = null)
    {
        var context = new DefaultHttpContext();
        var services = new ServiceCollection();
        services.AddSingleton<IPlaygroundPlanGate>(new FixedPlanGate(plan ?? PlaygroundPlanGate.Decide("sandbox", "trial")));
        context.RequestServices = services.BuildServiceProvider();
        context.Request.Method = method;
        context.Request.Path = path;
        context.Response.Body = new MemoryStream();
        if (key is not null)
            context.Request.Headers[PlaygroundApiKeys.HeaderName] = key;
        return context;
    }

    private static Task Run(FakeGate gate, Next next, HttpContext context, PlaygroundRateLimiter? limiter = null)
    {
        var middleware = new PlaygroundApiKeyMiddleware(next.InvokeAsync, NullLogger<PlaygroundApiKeyMiddleware>.Instance);
        return middleware.InvokeAsync(context, gate, limiter ?? new PlaygroundRateLimiter(100, TimeSpan.FromMinutes(1)));
    }

    private static async Task<string?> ErrorOf(HttpContext context)
    {
        context.Response.Body.Position = 0;
        using var doc = await JsonDocument.ParseAsync(context.Response.Body);
        return doc.RootElement.GetProperty("error").GetString();
    }

    private static PlaygroundKeyGate Gate(FakeKeys keys, FakeAuth auth)
    {
        var services = new ServiceCollection();
        services.AddMultiTenancy(); // the real tenant wiring, so tests see what the API sees
        services.AddSingleton<IEzofisAuthService>(auth);
        var provider = services.BuildServiceProvider();
        return new PlaygroundKeyGate(
            keys,
            new FakeResolver(),
            provider.GetRequiredService<IServiceScopeFactory>(),
            new MemoryCache(new MemoryCacheOptions()),
            new ConfigurationBuilder().Build(),
            NullLogger<PlaygroundKeyGate>.Instance);
    }

    private sealed class Next
    {
        public bool Called { get; private set; }
        public string? Authorization { get; private set; }
        public string? TenantHeader { get; private set; }
        public bool SawApiKeyHeader { get; private set; }
        public int Status { get; set; } = StatusCodes.Status200OK;

        public Task InvokeAsync(HttpContext context)
        {
            Called = true;
            Authorization = context.Request.Headers.Authorization.ToString();
            TenantHeader = context.Request.Headers[HttpTenantProvider.TenantIdHeaderName].ToString();
            SawApiKeyHeader = context.Request.Headers.ContainsKey(PlaygroundApiKeys.HeaderName);
            context.Response.StatusCode = Status;
            return Task.CompletedTask;
        }
    }

    private sealed class FakeGate : IPlaygroundKeyGate
    {
        public PlaygroundKeyCheck Result { get; set; } = PlaygroundKeyCheck.Fail("Invalid API key.");
        public int Checks { get; private set; }
        public List<(string Method, string Endpoint, int Status)> Usage { get; } = new();

        public Task<PlaygroundKeyCheck> CheckAsync(string apiKey, CancellationToken cancellationToken = default)
        {
            Checks++;
            return Task.FromResult(Result);
        }

        public Task<T> InTenantAsync<T>(Guid tenantId, Func<IServiceProvider, string, Task<T>> work, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Not used by the middleware.");

        public Task RecordUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs, CancellationToken cancellationToken = default)
        {
            Usage.Add((method, endpoint, statusCode));
            return Task.CompletedTask;
        }
    }

    private sealed class FakeResolver : ITenantConnectionStringResolver
    {
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>("Host=example.invalid;Database=tenant");
    }

    /// <summary>Only the API-key token method is used by the gate; everything else fails loudly.</summary>
    private sealed class FakeAuth : IEzofisAuthService
    {
        public bool Refuse { get; init; }
        public (Guid TenantId, string Email)? Last { get; private set; }

        public Task<LoginSuccess> IssueApiKeyAccessTokenAsync(Guid tenantId, string email, CancellationToken cancellationToken = default)
        {
            Last = (tenantId, email);
            if (Refuse)
                throw new UnauthorizedAccessException("The owner of this API key can no longer sign in.");
            return Task.FromResult(new LoginSuccess(Guid.NewGuid(), "token-for-" + email, "Bearer", 3600));
        }

        public Task<LoginResult> LoginAsync(string email, string password, Guid tenantId, string? loggedFrom = null, string? ipAddress = null, string? userAgent = null, CancellationToken cancellationToken = default, string? shareToken = null, string? signInviteToken = null) => throw new NotSupportedException();
        public Task<LoginResult> CompleteTwoFactorAsync(string tempToken, string code, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> SocialLoginAsync(string email, string provider, Guid tenantId, SocialProof? proof, CancellationToken cancellationToken = default, string? loggedFrom = null) => throw new NotSupportedException();
        public Task<LoginSuccess> RefreshAsync(string refreshToken, Guid tenantId, string? ipAddress = null, string? userAgent = null, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task RevokeRefreshTokenAsync(string refreshToken, Guid tenantId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> SetShareInvitePasswordAsync(string shareToken, string email, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> SetShareInviteSocialLoginAsync(string shareToken, string email, string provider, SocialProof? proof, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> SetSignInvitePasswordAsync(string inviteToken, string email, string password, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> SetSignInviteSocialLoginAsync(string inviteToken, string email, string provider, SocialProof? proof, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> IssuePortalAccessTokenAsync(Guid tenantId, string email, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> CompleteSignInviteOtpAsync(string inviteToken, string email, string otp, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<LoginResult> CompleteShareInviteOtpAsync(string shareToken, string email, string otp, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
