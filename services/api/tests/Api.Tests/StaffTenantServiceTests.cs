using SaaSApp.Api.Services.StaffTenants;
using SaaSApp.Catalog.Entities;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>Staff console → Tenants: which tenants Suspend refuses, and the status filter values.</summary>
public sealed class StaffTenantServiceTests
{
    [Fact]
    public void IsProtected_MatchesByIdOrByOwnerEmail_IgnoringCaseAndSpaces()
    {
        var id = Guid.NewGuid();
        var ids = new HashSet<Guid> { id };
        var emails = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "admin@example.com" };

        Assert.True(StaffTenantService.IsProtected(id, null, ids, emails));
        Assert.True(StaffTenantService.IsProtected(Guid.NewGuid(), " ADMIN@example.com ", ids, emails));
        Assert.False(StaffTenantService.IsProtected(Guid.NewGuid(), "owner@example.com", ids, emails));
        Assert.False(StaffTenantService.IsProtected(Guid.NewGuid(), null, ids, emails));
    }

    [Fact]
    public void Statuses_ListTheSwitchStatesAndEverySubscriptionState()
    {
        Assert.Equal(
            ["active", "suspended", TenantSubscriptionStatus.Trial, TenantSubscriptionStatus.Paid, TenantSubscriptionStatus.Expired],
            StaffTenantService.Statuses);
    }

    // The checks run before any database or sign-up call, so no dependencies are needed to test them.
    private static StaffTenantService Service() => new(null!, null!, null!, null!, null!, null!);

    [Theory]
    [InlineData("", "owner@example.com", "Passw0rd!", "Enter a tenant name")]
    [InlineData("Acme", "not-an-email", "Passw0rd!", "valid owner email")]
    [InlineData("Acme", "owner@example.com", "short", "password must be")]
    [InlineData("Acme", "owner@example.com", "Passw0rd!", "DMS, Workflow or both", 9)]
    public async Task Create_RefusesAnythingStaffCanFix_BeforeTouchingTheDatabase(
        string name, string email, string password, string expected, int license = 3)
    {
        var ex = await Assert.ThrowsAsync<StaffTenantException>(() => Service().CreateAsync(
            new CreateStaffTenantRequest(name, email, null, null, password, license, false), "staff@example.com", CancellationToken.None));
        Assert.Equal(400, ex.Status);
        Assert.Contains(expected, ex.Message);
    }
}
