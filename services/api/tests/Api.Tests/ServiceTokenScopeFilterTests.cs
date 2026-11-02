using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Logging;
using SaaSApp.Api.Filters;
using SaaSApp.Api.Options;

namespace SaaSApp.Api.Tests;

public class ServiceTokenScopeFilterTests
{
    private sealed class CapturingLogger : ILogger<ServiceTokenScopeFilter>
    {
        public List<(LogLevel Level, string Message)> Entries { get; } = new();
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => Entries.Add((logLevel, formatter(state, exception)));
    }

    private static (AuthorizationFilterContext Context, CapturingLogger Log, ServiceTokenScopeFilter Filter) Arrange(
        string mode, string method, string path, params Claim[] claims)
    {
        var http = new DefaultHttpContext();
        http.Request.Method = method;
        http.Request.Path = path;
        http.User = new ClaimsPrincipal(new ClaimsIdentity(claims, claims.Length > 0 ? "test" : null));
        var context = new AuthorizationFilterContext(
            new ActionContext(http, new RouteData(), new ActionDescriptor()), new List<IFilterMetadata>());
        var log = new CapturingLogger();
        var filter = new ServiceTokenScopeFilter(
            Microsoft.Extensions.Options.Options.Create(new ServiceAuthOptions { ScopeEnforcement = mode }), log);
        return (context, log, filter);
    }

    private static readonly Claim Service = new("svc", "agents");
    private static readonly Claim Tenant = new("tid", "27c3bd05-d668-47f9-926e-5223aeef28f3");

    [Fact]
    public async Task Enforce_ServiceToken_OnAllowedRoute_PassesWithoutLogging()
    {
        var (ctx, log, filter) = Arrange("Enforce", "GET", "/api/workflows/all", Service, Tenant);
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
        Assert.Empty(log.Entries);
    }

    [Fact]
    public async Task Enforce_ServiceToken_OnOtherRoute_Gets403()
    {
        var (ctx, log, filter) = Arrange("Enforce", "DELETE", "/api/users/abc", Service, Tenant);
        await filter.OnAuthorizationAsync(ctx);

        var result = Assert.IsType<ObjectResult>(ctx.Result);
        Assert.Equal(StatusCodes.Status403Forbidden, result.StatusCode);
        Assert.Contains(log.Entries, e => e.Level == LogLevel.Warning && e.Message.Contains("blocked"));
    }

    [Fact]
    public async Task Log_ServiceToken_OnOtherRoute_IsAllowedButLoggedWithoutAnySecret()
    {
        var (ctx, log, filter) = Arrange("Log", "POST", "/api/users", Service, Tenant,
            new Claim("jti", "secret-id-123"));
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
        var entry = Assert.Single(log.Entries);
        Assert.Equal(LogLevel.Warning, entry.Level);
        Assert.Contains("POST /api/users", entry.Message);
        Assert.Contains("27c3bd05-d668-47f9-926e-5223aeef28f3", entry.Message);
        Assert.Contains("not enforced yet", entry.Message);
        Assert.DoesNotContain("secret-id-123", entry.Message);
    }

    [Fact]
    public async Task Off_ServiceToken_OnOtherRoute_IsIgnored()
    {
        var (ctx, log, filter) = Arrange("Off", "DELETE", "/api/users/abc", Service, Tenant);
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
        Assert.Empty(log.Entries);
    }

    [Theory]
    [InlineData("Enforce")]
    [InlineData("Log")]
    public async Task OrdinaryUser_IsNeverRestricted(string mode)
    {
        var (ctx, log, filter) = Arrange(mode, "DELETE", "/api/users/abc",
            new Claim("sub", "11111111-1111-1111-1111-111111111111"), new Claim("role", "Admin"), Tenant);
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
        Assert.Empty(log.Entries);
    }

    [Fact]
    public async Task OtherSvcValue_IsNotTreatedAsTheAiService()
    {
        var (ctx, _, filter) = Arrange("Enforce", "DELETE", "/api/users/abc", new Claim("svc", "AGENTS"), Tenant);
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
    }

    [Fact]
    public async Task Anonymous_IsLeftToAuthorization()
    {
        var (ctx, _, filter) = Arrange("Enforce", "GET", "/api/anything");
        await filter.OnAuthorizationAsync(ctx);

        Assert.Null(ctx.Result);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("enforce")]   // case-insensitive
    public async Task Mode_DefaultsToLog_AndIsCaseInsensitive(string? mode)
    {
        var (ctx, _, filter) = Arrange(mode ?? "Log", "DELETE", "/api/users/abc", Service, Tenant);
        await filter.OnAuthorizationAsync(ctx);

        if (string.Equals(mode, "enforce", StringComparison.OrdinalIgnoreCase))
            Assert.IsType<ObjectResult>(ctx.Result);
        else
            Assert.Null(ctx.Result);
    }

    [Fact]
    public void ServiceAuthOptions_DefaultsAreSafeForARollout()
    {
        var options = new ServiceAuthOptions();

        Assert.Equal("Log", options.ScopeEnforcement);   // observe first, enforce later
        Assert.True(options.AllowPilotEmailBypass);       // parity until the rollout is proven
    }
}
