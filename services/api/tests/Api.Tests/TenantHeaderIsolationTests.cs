using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using SaaSApp.Api.Middleware;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;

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
}
