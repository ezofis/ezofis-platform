using MsOptions = Microsoft.Extensions.Options.Options;
using SaaSApp.Api.Services.Brevo;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>The trial IS the App: only unpaid, unpaired App tenants created under the trial model are locked.</summary>
public class SandboxTrialAppTests
{
    private static readonly DateTime From = new(2026, 11, 20, 0, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime Now = new(2026, 12, 10, 0, 0, 0, DateTimeKind.Utc);

    private sealed class NoPlan : ITenantPlanProvider
    {
        public Task<TenantPlan> GetPlanAsync(Tenant tenant, CancellationToken ct) => Task.FromResult(new TenantPlan(null, false));
    }

    private static SandboxService Service() => new(
        null!, new NoPlan(),
        MsOptions.Create(new SandboxOptions { TrialAppsCreatedFromUtc = From }), MsOptions.Create(new BrevoOptions()),
        null!, null!, null!, null!);

    private static Tenant Ended(Action<Tenant>? change = null)
    {
        var t = new Tenant
        {
            Id = Guid.NewGuid(), Name = "Acme", ConnectionString = "x",
            CreatedAtUtc = From.AddDays(1), Environment = TenantEnvironment.Live,
            SubscriptionStatus = TenantSubscriptionStatus.Trial, TrialEndsAtUtc = Now.AddDays(-1)
        };
        change?.Invoke(t);
        return t;
    }

    [Fact]
    public void Ended_trial_app_is_locked() => Assert.True(Service().IsLocked(Ended(), Now));

    [Fact]
    public void Running_trial_app_is_not_locked() =>
        Assert.False(Service().IsLocked(Ended(t => t.TrialEndsAtUtc = Now.AddDays(3)), Now));

    [Fact]
    public void Paid_app_is_not_locked() =>
        Assert.False(Service().IsLocked(Ended(t => t.SubscriptionStatus = TenantSubscriptionStatus.Paid), Now));

    [Fact]
    public void Legacy_tenant_before_trial_model_is_not_locked() =>
        Assert.False(Service().IsLocked(Ended(t => t.CreatedAtUtc = From.AddDays(-30)), Now));

    [Fact]
    public void Sandbox_of_an_app_is_not_a_trial_app() =>
        Assert.False(Service().IsTrialApp(Ended(t =>
        {
            t.Environment = TenantEnvironment.Sandbox;
            t.PairedTenantId = Guid.NewGuid();
        })));

    [Fact]
    public void Signup_sandbox_without_app_has_its_own_trial_and_locks()
    {
        var sbx = Ended(t => t.Environment = TenantEnvironment.Sandbox);
        Assert.True(SandboxService.IsPreLiveSandbox(sbx));
        Assert.True(Service().IsTrialApp(sbx));
        Assert.True(Service().IsLocked(sbx, Now));
    }

    [Fact]
    public void Trial_app_with_a_sandbox_is_still_a_trial_and_locks()
    {
        var app = Ended(t => t.PairedTenantId = Guid.NewGuid());
        Assert.True(Service().IsTrialApp(app));
        Assert.True(Service().IsLocked(app, Now));
    }

    [Fact]
    public void Paid_app_with_a_sandbox_is_not_a_trial() =>
        Assert.False(Service().IsTrialApp(Ended(t =>
        {
            t.PairedTenantId = Guid.NewGuid();
            t.SubscriptionStatus = TenantSubscriptionStatus.Paid;
        })));
}
