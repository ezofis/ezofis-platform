using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Services.MobilePush;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Infrastructure.Retention;

namespace SaaSApp.Api.Tests;

/// <summary>Folder retention and mobile push skip a tenant whose trial has ended (locked); active tenants still run.</summary>
public sealed class TrialLockBackgroundWorkTests
{
    private static readonly Guid Locked = Guid.Parse("10000000-0000-0000-0000-000000000001");
    private static readonly Guid Active = Guid.Parse("20000000-0000-0000-0000-000000000002");

    private sealed class FakeLock : ITenantLockCheck
    {
        public Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult(tenantId == Locked);
    }

    [Fact]
    public async Task Retention_pass_skips_a_locked_tenant_and_keeps_an_active_one()
    {
        var tenants = new List<(Guid Id, string Name)> { (Locked, "Ended trial"), (Active, "Paid") };

        var kept = await RetentionBackgroundService.UnlockedTenantsAsync(
            new FakeLock(), tenants, NullLogger.Instance, CancellationToken.None);

        Assert.Equal([(Active, "Paid")], kept);
    }

    [Fact]
    public async Task Mobile_push_skips_users_of_a_locked_tenant()
    {
        var user = Guid.NewGuid();
        var devices = new[]
        {
            new MobilePushDevice("a", user, Locked, "android"),
            new MobilePushDevice("b", user, Active, "android"),
            new MobilePushDevice("c", user, Active, "ios"),
        };

        var users = await RunMobilePushPollJob.UsersToCheckAsync(new FakeLock(), devices, NullLogger.Instance);

        var only = Assert.Single(users);
        Assert.Equal((Active, user), only.Key);
        Assert.Equal(2, only.Count());
    }

    [Fact]
    public async Task Hosts_without_the_trial_rules_lock_no_tenant()
    {
        Assert.False(await new NoTenantLockCheck().IsLockedAsync(Locked));
    }
}
