using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.OpenApi.Any;
using Microsoft.OpenApi.Models;
using SaaSApp.Api.Controllers.Auth;
using SaaSApp.Api.Controllers.Playground;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Swagger;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The playground key endpoints: keys are only ever managed by their signed-in owner, no password is ever taken, stored or returned,
/// the full key is never listed, and the endpoint list hides sign-in, admin and playground groups.
/// </summary>
public class PlaygroundApiKeysSecurityTests
{
    private const string Me = "me@example.com";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Theory]
    [InlineData(nameof(PlaygroundController.CreateKey))]
    [InlineData(nameof(PlaygroundController.RotateKey))]
    [InlineData(nameof(PlaygroundController.ListKeys))]
    [InlineData(nameof(PlaygroundController.RevokeKey))]
    [InlineData(nameof(PlaygroundController.GetUsage))]
    [InlineData(nameof(PlaygroundController.GetEndpoints))]
    public void Key_management_needs_a_signed_in_tenant_user(string action)
    {
        var method = typeof(PlaygroundController).GetMethod(action)!;
        Assert.Contains(AuthorizationPolicies.TenantUser, method.GetCustomAttributes<AuthorizeAttribute>().Select(a => a.Policy));
        Assert.Empty(method.GetCustomAttributes<AllowAnonymousAttribute>());
    }

    [Fact]
    public void Only_info_and_the_public_api_description_are_anonymous()
    {
        var anonymous = typeof(PlaygroundController)
            .GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)
            .Where(m => m.GetCustomAttributes<AllowAnonymousAttribute>().Any())
            .Select(m => m.Name)
            .OrderBy(n => n)
            .ToList();
        Assert.Equal(new[] { nameof(PlaygroundController.GetInfo), nameof(PlaygroundController.GetLlmsTxt), nameof(PlaygroundController.GetPublicOpenApi) }, anonymous);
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
    [InlineData(typeof(PlaygroundApiUsageLogDto))]
    [InlineData(typeof(PlaygroundCreateKeyRequest))]
    public void Stored_and_listed_contracts_carry_no_password_and_no_full_key(Type contract)
    {
        var names = contract.GetProperties().Select(p => p.Name).ToList();
        Assert.DoesNotContain(names, n => n.Contains("Password", StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain("ApiKey", names);
    }

    [Fact]
    public void The_old_proxy_and_password_era_controllers_are_gone()
    {
        var controllers = typeof(PlaygroundController).Assembly.GetTypes()
            .Where(t => t.Namespace == typeof(PlaygroundController).Namespace && typeof(ControllerBase).IsAssignableFrom(t))
            .Select(t => t.Name)
            .ToList();
        Assert.Equal(new[] { nameof(PlaygroundController) }, controllers);
    }

    [Theory]
    [InlineData(null, 7)]
    [InlineData("   ", 7)]
    [InlineData("Import script", -1)]
    [InlineData("Import script", 366)]
    public async Task Creating_a_key_needs_a_name_and_a_valid_expiry(string? name, int days)
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, Me).CreateKey(new PlaygroundCreateKeyRequest(name, days, null), CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal(0, keys.Calls);
    }

    [Fact]
    public async Task Creating_a_key_with_a_too_long_name_is_refused()
    {
        var name = new string('a', PlaygroundController.MaxKeyNameLength + 1);
        var result = await Controller(new FakeKeys(), Me).CreateKey(new PlaygroundCreateKeyRequest(name, 7, null), CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(result);
    }

    [Fact]
    public async Task A_key_is_created_for_the_signed_in_user_in_their_organization()
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, Me).CreateKey(
            new PlaygroundCreateKeyRequest("  Import script  ", 30, "read-write"), CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        var created = Assert.Single(keys.Created);
        Assert.Equal(Me, created.Email);
        Assert.Equal("Import script", created.KeyLabel);
        Assert.Equal("read-write", created.Scope);
        Assert.InRange(created.ExpiresAtUtc!.Value, DateTime.UtcNow.AddDays(29), DateTime.UtcNow.AddDays(31));
        Assert.Equal(Tenant, keys.LastTenant);
    }

    [Fact]
    public async Task Creating_without_a_sign_in_email_is_refused()
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, null).CreateKey(new PlaygroundCreateKeyRequest("Import script", 7, null), CancellationToken.None);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(keys.Created);
    }

    [Fact]
    public async Task Rotating_keeps_name_access_and_expiry_and_revokes_the_old_key()
    {
        var keys = new FakeKeys();
        var expires = DateTime.UtcNow.AddDays(10);
        var old = keys.Add("pg_" + "old" + "key0123456789abcdef", Tenant, Me, PlaygroundKeyScope.ReadWrite, expires);
        old.KeyLabel = "Import script";

        var result = await Controller(keys, Me).RotateKey(old.Id, CancellationToken.None);

        Assert.IsType<OkObjectResult>(result);
        var created = Assert.Single(keys.Created);
        Assert.Equal("Import script", created.KeyLabel);
        Assert.Equal(PlaygroundKeyScope.ReadWrite, created.Scope);
        Assert.Equal(expires, created.ExpiresAtUtc);
        Assert.Equal(new[] { old.Id }, keys.Revoked);
        Assert.Equal(new[] { "create", "revoke" }, keys.Steps); // never leaves the owner with no key
    }

    [Fact]
    public async Task Rotating_someone_elses_key_is_not_found()
    {
        var keys = new FakeKeys();
        var other = keys.Add("pg_" + "other" + "key0123456789abcd", Tenant, "someone@example.com");

        var result = await Controller(keys, Me).RotateKey(other.Id, CancellationToken.None);

        Assert.IsType<NotFoundObjectResult>(result);
        Assert.Empty(keys.Created);
        Assert.Empty(keys.Revoked);
    }

    [Fact]
    public async Task Rotating_an_expired_key_is_refused()
    {
        var keys = new FakeKeys();
        var old = keys.Add("pg_" + "expired" + "key0123456789ab", Tenant, Me, expiresAtUtc: DateTime.UtcNow.AddDays(-1));

        var result = await Controller(keys, Me).RotateKey(old.Id, CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Empty(keys.Created);
    }

    [Fact]
    public async Task A_sign_in_without_an_email_is_refused()
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, null).ListKeys(CancellationToken.None);
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Equal(0, keys.Calls);
    }

    [Fact]
    public async Task Listing_uses_the_callers_own_email()
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, "ME@example.com").ListKeys(CancellationToken.None);
        Assert.IsType<OkObjectResult>(result);
        Assert.Equal("ME@example.com", keys.LastEmail);
    }

    [Fact]
    public async Task Usage_is_for_the_caller_and_the_chosen_period()
    {
        var keys = new FakeKeys();
        var result = await Controller(keys, Me).GetUsage(30, CancellationToken.None);
        Assert.IsType<OkObjectResult>(result);
        Assert.Equal(Me, keys.LastEmail);
        Assert.Equal(30, keys.LastDays);
    }

    [Fact]
    public async Task Revoking_a_key_that_is_not_yours_is_not_found()
    {
        var keys = new FakeKeys { RevokeResult = false };
        var result = await Controller(keys, Me).RevokeKey(Guid.NewGuid(), CancellationToken.None);
        Assert.IsType<NotFoundObjectResult>(result);
        Assert.Equal(Me, keys.LastEmail);
    }

    [Theory]
    [InlineData("/api/auth/tenants", true)]
    [InlineData("/api/auth", true)]
    [InlineData("/api/admin/staff", true)]
    [InlineData("/api/playground/keys", true)]
    [InlineData("/api/Signup", true)]
    [InlineData("/api/workflows", false)]
    [InlineData("/api/authority-matrix", false)]
    public void Endpoint_list_hides_sign_in_admin_and_playground_groups(string path, bool hidden)
    {
        Assert.Equal(hidden, PlaygroundController.IsHiddenPath(path));
    }

    [Fact]
    public void Filtered_endpoint_list_keeps_only_public_operations()
    {
        var doc = new OpenApiDocument
        {
            Info = new OpenApiInfo { Title = "t", Version = "v1" },
            Paths = new OpenApiPaths
            {
                // Same path: the public GET stays, the unmarked POST goes.
                ["/api/workflows"] = Item((OperationType.Get, true), (OperationType.Post, false)),
                ["/api/workflow-sla"] = Item((OperationType.Get, false)),
                // Hidden groups go even when marked by mistake.
                ["/api/auth/ezofis/login"] = Item((OperationType.Post, true)),
                ["/api/admin/staff"] = Item((OperationType.Get, true)),
                ["/api/playground/keys"] = Item((OperationType.Get, true))
            }
        };

        var json = PlaygroundController.FilteredOpenApiJson(doc);

        Assert.Single(doc.Paths);
        Assert.True(doc.Paths["/api/workflows"].Operations.ContainsKey(OperationType.Get));
        Assert.False(doc.Paths["/api/workflows"].Operations.ContainsKey(OperationType.Post));
        Assert.DoesNotContain("/api/workflow-sla", json);
        Assert.DoesNotContain("/api/auth", json);
        Assert.DoesNotContain("/api/admin", json);
        Assert.DoesNotContain("/api/playground", json);
    }

    private static OpenApiPathItem Item(params (OperationType Type, bool Public)[] operations)
    {
        var item = new OpenApiPathItem();
        foreach (var (type, isPublic) in operations)
        {
            var operation = new OpenApiOperation();
            if (isPublic)
                operation.Extensions[PublicApiOperationFilter.Extension] = new OpenApiBoolean(true);
            item.Operations[type] = operation;
        }
        return item;
    }

    [Fact]
    public async Task An_unpaid_live_app_cannot_create_or_rotate_keys()
    {
        var keys = new FakeKeys();
        var controller = Controller(keys, "me@example.com", PlaygroundPlanGate.Decide("live", "trial"));

        var created = await controller.CreateKey(new PlaygroundCreateKeyRequest("Script", 30, "read"), CancellationToken.None);
        var rotated = await controller.RotateKey(Guid.NewGuid(), CancellationToken.None);

        foreach (var result in new[] { created, rotated })
        {
            var refused = Assert.IsType<ObjectResult>(result);
            Assert.Equal(StatusCodes.Status403Forbidden, refused.StatusCode);
            Assert.Contains(PlaygroundKeyPlan.BlockedCode, System.Text.Json.JsonSerializer.Serialize(refused.Value));
        }
    }

    [Fact]
    public async Task A_live_app_on_an_open_trial_can_create_keys()
    {
        var now = DateTime.UtcNow;
        var controller = Controller(new FakeKeys(), "me@example.com", PlaygroundPlanGate.Decide("live", "trial", now.AddDays(4), null, now));

        var created = await controller.CreateKey(new PlaygroundCreateKeyRequest("Script", 30, "read"), CancellationToken.None);

        Assert.IsType<OkObjectResult>(created);
    }

    [Fact]
    public async Task A_live_app_whose_trial_ended_cannot_create_keys()
    {
        var now = DateTime.UtcNow;
        var controller = Controller(new FakeKeys(), "me@example.com", PlaygroundPlanGate.Decide("live", "trial", now.AddMinutes(-1), null, now));

        var created = await controller.CreateKey(new PlaygroundCreateKeyRequest("Script", 30, "read"), CancellationToken.None);

        var refused = Assert.IsType<ObjectResult>(created);
        Assert.Equal(StatusCodes.Status403Forbidden, refused.StatusCode);
        Assert.Contains(PlaygroundKeyPlan.BlockedCode, System.Text.Json.JsonSerializer.Serialize(refused.Value));
    }

    private static PlaygroundController Controller(FakeKeys keys, string? email, PlaygroundKeyPlan? plan = null)
    {
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection();
        Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddSingleton<IPlaygroundPlanGate>(
            services, new FixedPlan(plan ?? PlaygroundPlanGate.Decide("sandbox", "trial")));
        var tenancy = new FakeTenancy();
        var claims = email is null ? Array.Empty<Claim>() : new[] { new Claim("email", email) };
        var configuration = new ConfigurationBuilder().Build();
        return new PlaygroundController(
            keys,
            tenancy,
            tenancy,
            tenancy,
            configuration,
            new MemoryCache(new MemoryCacheOptions()),
            NullLogger<PlaygroundController>.Instance)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")),
                    RequestServices = Microsoft.Extensions.DependencyInjection.ServiceCollectionContainerBuilderExtensions.BuildServiceProvider(services)
                }
            }
        };
    }

    private sealed class FixedPlan(PlaygroundKeyPlan plan) : IPlaygroundPlanGate
    {
        public Task<PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default) => Task.FromResult(plan);
    }

    private sealed class FakeTenancy : ITenantProvider, ITenantConnectionProvider, ITenantConnectionStringResolver
    {
        public Guid? GetTenantId() => Tenant;
        public string? ConnectionString => "Host=example.invalid";
        public void SetConnectionString(string connectionString) { }
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>("Host=example.invalid");
    }
}

/// <summary>In-memory key store for playground tests. Records which email each call was made for.</summary>
internal sealed class FakeKeys : IPlaygroundApiKeyService
{
    public int Calls { get; private set; }
    public string? LastEmail { get; private set; }
    public bool RevokeResult { get; init; } = true;
    public Dictionary<string, PlaygroundApiKeyDto> ByKey { get; } = new();
    public Dictionary<string, PlaygroundApiKeyRoute> Routes { get; } = new();
    public List<RecordPlaygroundApiUsageRequest> Usage { get; } = new();
    public List<CreatePlaygroundApiKeyRequest> Created { get; } = new();
    public List<Guid> Revoked { get; } = new();
    /// <summary>Order of writes ("create", "revoke").</summary>
    public List<string> Steps { get; } = new();
    public Guid? LastTenant { get; private set; }

    public Task<PlaygroundApiKeyCreated> CreateAsync(Guid tenantId, string cs, CreatePlaygroundApiKeyRequest request, CancellationToken ct = default)
    {
        Calls++;
        LastEmail = request.Email;
        LastTenant = tenantId;
        Created.Add(request);
        Steps.Add("create");
        var key = PlaygroundApiKeys.Generate();
        var dto = new PlaygroundApiKeyDto { Id = Guid.NewGuid(), TenantId = tenantId, Email = request.Email, KeyHint = PlaygroundApiKeys.Hint(key), IsActive = true };
        return Task.FromResult(new PlaygroundApiKeyCreated(dto, key));
    }

    public Task<IReadOnlyList<PlaygroundApiKeyDto>> ListAsync(Guid tenantId, string cs, string email, CancellationToken ct = default)
    {
        Calls++;
        LastEmail = email;
        return Task.FromResult<IReadOnlyList<PlaygroundApiKeyDto>>(ByKey.Values
            .Where(k => k.IsActive && string.Equals(k.Email, email, StringComparison.OrdinalIgnoreCase))
            .ToList());
    }

    public Task<bool> RevokeAsync(Guid tenantId, string cs, string email, Guid keyId, CancellationToken ct = default)
    {
        Calls++;
        LastEmail = email;
        if (RevokeResult)
        {
            Revoked.Add(keyId);
            Steps.Add("revoke");
        }
        return Task.FromResult(RevokeResult);
    }

    public Task<PlaygroundApiKeyRoute?> FindRouteAsync(string apiKey, CancellationToken ct = default)
    {
        Calls++;
        return Task.FromResult(Routes.TryGetValue(apiKey, out var route) ? route : null);
    }

    public Task<PlaygroundApiKeyDto?> GetByApiKeyAsync(Guid tenantId, string cs, string apiKey, CancellationToken ct = default)
    {
        Calls++;
        return Task.FromResult(ByKey.TryGetValue(apiKey, out var dto) ? dto : null);
    }

    public Task RecordUsageAsync(Guid tenantId, string cs, RecordPlaygroundApiUsageRequest request, CancellationToken ct = default)
    {
        Usage.Add(request);
        return Task.CompletedTask;
    }

    public int? LastDays { get; private set; }

    public Task<PlaygroundApiUsageSummaryDto> GetUsageAsync(Guid tenantId, string cs, string email, int days = PlaygroundApiUsage.DefaultDays, CancellationToken ct = default)
    {
        Calls++;
        LastEmail = email;
        LastDays = days;
        return Task.FromResult(new PlaygroundApiUsageSummaryDto());
    }

    /// <summary>Adds a key that <see cref="FindRouteAsync"/> and <see cref="GetByApiKeyAsync"/> will find.</summary>
    public PlaygroundApiKeyDto Add(string apiKey, Guid tenantId, string email, string scope = PlaygroundKeyScope.Read, DateTime? expiresAtUtc = null)
    {
        var dto = new PlaygroundApiKeyDto
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Email = email,
            KeyHint = PlaygroundApiKeys.Hint(apiKey),
            Scope = scope,
            ExpiresAtUtc = expiresAtUtc,
            IsActive = true,
            IsExpired = expiresAtUtc < DateTime.UtcNow
        };
        ByKey[apiKey] = dto;
        Routes[apiKey] = new PlaygroundApiKeyRoute(tenantId, dto.Id, email);
        return dto;
    }
}
