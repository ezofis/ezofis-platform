using Microsoft.Extensions.Options;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>The tenant's current plan (Starter | Business | Enterprise), or null when unknown.</summary>
public interface ITenantPlanProvider
{
    Task<string?> GetPlanAsync(Tenant tenant, CancellationToken ct);
}

/// <summary>
/// Stand-in until the license module exposes the current plan: a paid App gets Sandbox:DefaultPaidPlan (unset = no
/// plan, so Create sandbox stays off). Trials and sandboxes have no plan here.
/// </summary>
public sealed class ConfigTenantPlanProvider(IOptions<SandboxOptions> options) : ITenantPlanProvider
{
    public Task<string?> GetPlanAsync(Tenant tenant, CancellationToken ct) =>
        Task.FromResult(tenant.SubscriptionStatus == TenantSubscriptionStatus.Paid && !string.IsNullOrWhiteSpace(options.Value.DefaultPaidPlan)
            ? options.Value.DefaultPaidPlan!.Trim()
            : null);
}
