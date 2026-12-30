using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Routing;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Middleware;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>A token is good for its own organization only; <c>X-Tenant-Id</c> can't move it to another one.</summary>
public sealed class TenantHeaderIsolationTests
{
    private static readonly Guid OrgA = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000001");
    private static readonly Guid OrgB = Guid.Parse("bbbbbbbb-0000-0000-0000-000000000002");

    private sealed class Resolver : ITenantConnectionStringResolver
    {
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>($"Host=localhost;Database={(tenantId == OrgA ? "org_a" : "org_b")}");
    }

    private sealed record Outcome(int Status, string? Database, bool ReachedNext, Guid? Tenant, bool SignedIn);

    private static ClaimsPrincipal User(string claimType, Guid? tenant)
    {
        var claims = new List<Claim> { new("email", "person@example.com") };
        if (tenant is { } id)
            claims.Add(new Claim(claimType, id.ToString()));
        return new ClaimsPrincipal(new ClaimsIdentity(claims, "test"));
    }

    private static ClaimsPrincipal UserOfA => User("tid", OrgA);

    private static Endpoint Protected => Make(new AuthorizeAttribute());
    private static Endpoint Open => Make(new AuthorizeAttribute(), new AllowAnonymousAttribute());
    private static Endpoint NoAttributes => Make();
    private static Endpoint Make(params object[] metadata) =>
        new(_ => Task.CompletedTask, new EndpointMetadataCollection(metadata), "test");

    private static async Task<Outcome> Run(
        ClaimsPrincipal? user, string? header, Endpoint? endpoint = null, Guid? fromEmail = null)
    {
        var http = new DefaultHttpContext();
        http.Response.Body = new MemoryStream();
        http.Request.Path = "/api/repositories";
        http.SetEndpoint(endpoint ?? Protected);
        if (user is not null) http.User = user;
        if (header is not null) http.Request.Headers["X-Tenant-Id"] = header;
        if (fromEmail is { } resolved)
            http.Items[HttpTenantProvider.ResolvedTenantIdFromEmailItemKey] = resolved;

        var provider = new HttpTenantProvider(new HttpContextAccessor { HttpContext = http });
        var connection = new TenantConnectionProvider();
        var reached = false;
        var middleware = new TenantConnectionMiddleware(_ => { reached = true; return Task.CompletedTask; });
        await middleware.InvokeAsync(http, provider, new Resolver(), connection);

        var database = connection.ConnectionString is { } cs
            ? new Npgsql.NpgsqlConnectionStringBuilder(cs).Database
            : null;
        return new Outcome(http.Response.StatusCode, database, reached, provider.GetTenantId(),
            http.User.Identity?.IsAuthenticated == true);
    }

    /// <summary>A resolver that still has the deleted tenant cached until told to forget it.</summary>
    private sealed class StaleResolver(bool stillListed) : ITenantConnectionStringResolver
    {
        private bool _forgotten;

        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult(_forgotten && !stillListed ? null : "Host=localhost;Database=org_a");

        public void Forget(Guid tenantId) => _forgotten = true;
    }

    private static async Task<(int Status, string Body)> RunAgainstDatabaseError(string sqlState, bool stillListed)
    {
        var http = new DefaultHttpContext { User = UserOfA };
        http.Response.Body = new MemoryStream();
        http.SetEndpoint(Protected);

        var provider = new HttpTenantProvider(new HttpContextAccessor { HttpContext = http });
        var middleware = new TenantConnectionMiddleware(_ => throw new InvalidOperationException(
            "wrapped", new Npgsql.PostgresException("failed", "FATAL", "FATAL", sqlState)));
        await middleware.InvokeAsync(http, provider, new StaleResolver(stillListed), new TenantConnectionProvider());

        http.Response.Body.Position = 0;
        return (http.Response.StatusCode, await new StreamReader(http.Response.Body).ReadToEndAsync());
    }

    [Fact]
    public async Task Deleted_tenant_with_a_cached_connection_is_answered_as_unavailable()
    {
        var (status, body) = await RunAgainstDatabaseError("3D000", stillListed: false);

        Assert.Equal(StatusCodes.Status404NotFound, status);
        Assert.Contains(TenantConnectionMiddleware.TenantUnavailableCode, body);
    }

    [Fact]
    public async Task Missing_database_of_a_listed_tenant_stays_an_error() =>
        await Assert.ThrowsAsync<InvalidOperationException>(() => RunAgainstDatabaseError("3D000", stillListed: true));

    [Fact]
    public async Task Other_database_errors_are_left_alone() =>
        await Assert.ThrowsAsync<InvalidOperationException>(() => RunAgainstDatabaseError("42P01", stillListed: false));

    private static async Task<(int Status, string Body)> RunShareAgainstMissingDatabase(bool stillListed)
    {
        var http = new DefaultHttpContext { User = UserOfA };
        http.Response.Body = new MemoryStream();
        http.Request.Method = "GET";
        http.Request.Path = $"/api/repositories/{Guid.NewGuid()}";
        http.Request.Headers[RepositoryShareMiddleware.ShareTokenHeaderName] = "token";
        http.Items[RepositoryShareContext.HttpContextItemKey] = new RepositoryShareContext(
            new RepositoryShareAccess(OrgB, Guid.NewGuid(), null, "token", ReadOnly: true, null, default!, null));

        var middleware = new RepositoryShareMiddleware(_ => throw new Npgsql.PostgresException("failed", "FATAL", "FATAL", "3D000"));
        await middleware.InvokeAsync(http, null!, new StaleResolver(stillListed), new TenantConnectionProvider());

        http.Response.Body.Position = 0;
        return (http.Response.StatusCode, await new StreamReader(http.Response.Body).ReadToEndAsync());
    }

    [Fact]
    public async Task Share_from_a_deleted_organization_is_not_found_and_keeps_the_viewer_signed_in()
    {
        var (status, body) = await RunShareAgainstMissingDatabase(stillListed: false);

        Assert.Equal(StatusCodes.Status404NotFound, status);
        Assert.DoesNotContain(TenantConnectionMiddleware.TenantUnavailableCode, body);
    }

    [Fact]
    public async Task Share_from_a_listed_organization_without_a_database_stays_an_error() =>
        await Assert.ThrowsAsync<Npgsql.PostgresException>(() => RunShareAgainstMissingDatabase(stillListed: true));

    private static void AssertRefused(Outcome outcome)
    {
        Assert.Equal(StatusCodes.Status403Forbidden, outcome.Status);
        Assert.False(outcome.ReachedNext);
        Assert.Null(outcome.Database);
    }

    [Fact]
    public async Task Header_naming_another_organization_is_refused() =>
        AssertRefused(await Run(UserOfA, OrgB.ToString()));

    [Fact]
    public async Task Email_header_resolving_to_another_organization_is_refused() =>
        AssertRefused(await Run(UserOfA, "someone@example.com", fromEmail: OrgB));

    [Fact]
    public async Task Entra_style_directory_claim_does_not_open_a_named_organization() =>
        AssertRefused(await Run(
            User("http://schemas.microsoft.com/identity/claims/tenantid", Guid.NewGuid()), OrgB.ToString()));

    [Fact]
    public async Task Token_without_an_organization_is_refused() =>
        AssertRefused(await Run(User("tid", null), OrgB.ToString()));

    [Fact]
    public async Task A_second_identity_for_another_organization_is_refused()
    {
        var user = UserOfA;
        user.AddIdentity((ClaimsIdentity)User("tid", OrgB).Identity!);
        AssertRefused(await Run(user, OrgB.ToString()));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Own_organization_is_served(bool sendHeader)
    {
        var outcome = await Run(UserOfA, sendHeader ? OrgA.ToString().ToUpperInvariant() : null);
        Assert.True(outcome.ReachedNext);
        Assert.Equal("org_a", outcome.Database);
        Assert.True(outcome.SignedIn);
    }

    [Fact]
    public async Task Signed_out_caller_still_picks_the_organization_with_the_header()
    {
        var outcome = await Run(null, OrgB.ToString(), Open);
        Assert.True(outcome.ReachedNext);
        Assert.Equal("org_b", outcome.Database);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Open_endpoint_ignores_a_token_from_another_organization(bool allowAnonymousAttribute)
    {
        // For example signing in to organization B while the browser still holds a token of A.
        var outcome = await Run(UserOfA, OrgB.ToString(), allowAnonymousAttribute ? Open : NoAttributes);
        Assert.True(outcome.ReachedNext);
        Assert.Equal("org_b", outcome.Database);
        Assert.False(outcome.SignedIn);
    }

    [Theory]
    [InlineData(typeof(PortalsController))]
    [InlineData(typeof(PortalLinksController))]
    [InlineData(typeof(PortalLinkShareController))]
    [InlineData(typeof(PortalAuthController))]
    public async Task Portal_routes_never_act_for_a_token_in_another_organization(Type controller)
    {
        var actions = controller.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => m.GetCustomAttributes<HttpMethodAttribute>().Any())
            .ToList();
        Assert.NotEmpty(actions);

        foreach (var action in actions)
        {
            var metadata = controller.GetCustomAttributes(true).Concat(action.GetCustomAttributes(true)).ToArray();
            var outcome = await Run(UserOfA, OrgB.ToString(), Make(metadata));

            // The public portal read and visitor sign-in stay open, as a signed-out caller. Everything else is refused.
            if (metadata.OfType<IAllowAnonymous>().Any())
            {
                Assert.True(controller == typeof(PortalAuthController) || action.Name == nameof(PortalsController.Public));
                Assert.True(outcome.ReachedNext);
                Assert.False(outcome.SignedIn);
            }
            else
            {
                AssertRefused(outcome);
            }
        }
    }
}
