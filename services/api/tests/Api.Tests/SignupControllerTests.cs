using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

/// <summary>POST /api/Signup is anonymous: its response must never carry the tenant database connection string.</summary>
public class SignupControllerTests
{
    private sealed class FakeSignupService : ITenantSignupService
    {
        public TenantSignupRequest? Last { get; private set; }

        public Task<TenantSignupResult> SignupAsync(TenantSignupRequest request, CancellationToken cancellationToken = default)
        {
            Last = request;
            return Task.FromResult(new TenantSignupResult(
                Guid.Parse("11111111-2222-3333-4444-555555555555"),
                "Acme",
                "ezofis_Tenant_11111111",
                "Host=db.example.com;Database=ezofis_Tenant_11111111;Username=admin;Password=super-secret"));
        }

        public Task<int> CopyUsersAsync(string sandboxConnectionString, Guid sandboxTenantId, string appConnectionString, Guid appTenantId,
            IReadOnlyCollection<string> emails, CancellationToken cancellationToken)
            => Task.FromResult(0);
    }

    [Fact]
    public async Task Signup_ReturnsTheTenantIdentity_WithoutTheConnectionString()
    {
        var controller = NewController(new FakeSignupService());

        var result = await controller.Signup(new SignupRequest(Name: "Acme", Email: "owner@example.com"), CancellationToken.None);

        var created = Assert.IsType<CreatedAtActionResult>(result);
        var json = JsonSerializer.Serialize(created.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web));

        Assert.Contains("11111111-2222-3333-4444-555555555555", json);
        Assert.Contains("ezofis_Tenant_11111111", json);
        Assert.DoesNotContain("connectionString", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("super-secret", json);
        Assert.DoesNotContain("Password", json, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Signup_PassesSandboxActivationThrough(bool startInSandbox)
    {
        var service = new FakeSignupService();
        var controller = NewController(service);

        await controller.Signup(new SignupRequest(Name: "Acme", Email: "owner@example.com", StartInSandbox: startInSandbox),
            CancellationToken.None);

        Assert.Equal(startInSandbox, service.Last?.StartInSandbox);
    }

    // The sign-up call itself never touches the catalog or a social token: those are for the saved "Create account" details.
    private static SignupController NewController(ITenantSignupService service) =>
        new(service, null!, null!, NullLogger<SignupController>.Instance);
}
