using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Controllers.Auth;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

/// <summary>
/// /api/playground used to be anonymous and returned each user's stored (base64) password;
/// /api/auth/emails listed every user's email without sign-in. These tests keep both closed.
/// </summary>
public class PlaygroundApiKeysSecurityTests
{
    private const string Me = "me@example.com";
    private const string Other = "other@example.com";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Fact]
    public void Playground_endpoints_require_a_signed_in_tenant_user()
    {
        var type = typeof(PlaygroundApiKeysController);
        var policies = type.GetCustomAttributes<AuthorizeAttribute>(true).Select(a => a.Policy).ToList();
        Assert.Contains(AuthorizationPolicies.TenantUser, policies);
        Assert.Empty(type.GetCustomAttributes<AllowAnonymousAttribute>(true));
        foreach (var method in type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly))
            Assert.Empty(method.GetCustomAttributes<AllowAnonymousAttribute>(true));
    }

    [Fact]
    public void Anonymous_email_list_endpoint_is_gone()
    {
        var routes = typeof(AuthLookupController)
            .GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)
            .SelectMany(m => m.GetCustomAttributes<HttpMethodAttribute>(true))
            .Select(a => a.Template)
            .ToList();
        Assert.DoesNotContain("emails", routes);
    }

    [Theory]
    [InlineData(typeof(PlaygroundApiKeyDto))]
    [InlineData(typeof(CreatePlaygroundApiKeyRequest))]
    public void Playground_contracts_carry_no_password(Type contract)
    {
        Assert.DoesNotContain(contract.GetProperties(), p => p.Name.Contains("Password", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task Listing_someone_elses_keys_is_refused_before_the_database()
    {
        var service = new FakeService();
        var result = await Controller(service, Me).ListApiKeys(Other, CancellationToken.None);

        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Equal(0, service.Calls);
    }

    [Fact]
    public async Task A_token_without_an_email_is_refused()
    {
        var service = new FakeService();
        var result = await Controller(service, email: null).ListApiKeys(null, CancellationToken.None);

        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Equal(0, service.Calls);
    }

    [Fact]
    public async Task Listing_without_an_email_lists_the_callers_own_keys()
    {
        var service = new FakeService();
        var result = await Controller(service, Me).ListApiKeys(null, CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Me, service.LastEmail);
    }

    [Fact]
    public async Task Creating_a_key_always_uses_the_callers_email()
    {
        var service = new FakeService();
        var request = new CreatePlaygroundApiKeyRequest(null, "pg_test", "label", null);
        var result = await Controller(service, Me).CreateApiKey(request, CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Me, service.LastEmail);
    }

    [Fact]
    public async Task Creating_a_key_for_someone_else_is_refused()
    {
        var service = new FakeService();
        var request = new CreatePlaygroundApiKeyRequest(Other, "pg_test", "label", null);
        var result = await Controller(service, Me).CreateApiKey(request, CancellationToken.None);

        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Equal(0, service.Calls);
    }

    [Fact]
    public async Task Looking_up_someone_elses_key_returns_not_found()
    {
        var service = new FakeService { KeyOwner = Other };
        var lookup = await Controller(service, Me).LookupApiKey("pg_theirs", CancellationToken.None);
        var byKey = await Controller(service, Me).GetApiKeyByValue("pg_theirs", CancellationToken.None);

        Assert.IsType<NotFoundObjectResult>(lookup);
        Assert.IsType<NotFoundObjectResult>(byKey);
    }

    [Fact]
    public async Task Looking_up_your_own_key_works()
    {
        var service = new FakeService { KeyOwner = "ME@example.com" };
        var result = await Controller(service, Me).GetApiKeyByValue("pg_mine", CancellationToken.None);

        var record = Assert.IsType<PlaygroundApiKeyDto>(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Equal("ME@example.com", record.Email);
    }

    private static PlaygroundApiKeysController Controller(FakeService service, string? email)
    {
        var tenancy = new FakeTenancy();
        var claims = email is null ? Array.Empty<Claim>() : new[] { new Claim("email", email) };
        return new PlaygroundApiKeysController(service, tenancy, tenancy, tenancy, NullLogger<PlaygroundApiKeysController>.Instance)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")) }
            }
        };
    }

    private sealed class FakeTenancy : ITenantProvider, ITenantConnectionProvider, ITenantConnectionStringResolver
    {
        public Guid? GetTenantId() => Tenant;
        public string? ConnectionString => "Host=example.invalid";
        public void SetConnectionString(string connectionString) { }
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>("Host=example.invalid");
    }

    private sealed class FakeService : IPlaygroundApiKeyService
    {
        public int Calls { get; private set; }
        public string? LastEmail { get; private set; }
        public string KeyOwner { get; init; } = Me;

        public Task<PlaygroundApiKeyDto> CreateAsync(Guid tenantId, string cs, CreatePlaygroundApiKeyRequest request, CancellationToken ct = default)
        {
            Calls++;
            LastEmail = request.Email;
            return Task.FromResult(new PlaygroundApiKeyDto { Email = request.Email ?? "", ApiKey = request.ApiKey });
        }

        public Task<IReadOnlyList<PlaygroundApiKeyDto>> ListAsync(Guid tenantId, string cs, string email, CancellationToken ct = default)
        {
            Calls++;
            LastEmail = email;
            return Task.FromResult<IReadOnlyList<PlaygroundApiKeyDto>>(Array.Empty<PlaygroundApiKeyDto>());
        }

        public Task<PlaygroundApiKeyLookupDto?> LookupByApiKeyAsync(string apiKey, CancellationToken ct = default)
        {
            Calls++;
            return Task.FromResult<PlaygroundApiKeyLookupDto?>(new PlaygroundApiKeyLookupDto { TenantId = Tenant, Email = KeyOwner, ApiKey = apiKey, IsActive = true });
        }

        public Task<PlaygroundApiKeyDto?> GetByApiKeyAsync(Guid tenantId, string cs, string apiKey, CancellationToken ct = default)
        {
            Calls++;
            return Task.FromResult<PlaygroundApiKeyDto?>(new PlaygroundApiKeyDto { TenantId = tenantId, Email = KeyOwner, ApiKey = apiKey, IsActive = true });
        }

        public Task RecordUsageAsync(Guid tenantId, string cs, RecordPlaygroundApiUsageRequest request, CancellationToken ct = default)
        {
            Calls++;
            LastEmail = request.Email;
            return Task.CompletedTask;
        }

        public Task<PlaygroundApiUsageSummaryDto> GetUsageAsync(Guid tenantId, string cs, string email, CancellationToken ct = default)
        {
            Calls++;
            LastEmail = email;
            return Task.FromResult(new PlaygroundApiUsageSummaryDto());
        }
    }
}
