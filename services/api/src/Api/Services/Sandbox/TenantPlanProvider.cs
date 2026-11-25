using SaaSApp.Api.Services.Licensing;
using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>The tenant's plan name (null when unknown) and whether its license allows a sandbox.</summary>
public sealed record TenantPlan(string? Plan, bool CanCreateSandbox);

public interface ITenantPlanProvider
{
    Task<TenantPlan> GetPlanAsync(Tenant tenant, CancellationToken ct);
}

/// <summary>
/// Reads the license module's current license (GET api/license/current): a sandbox is allowed for an ACTIVE or GRACE
/// Starter / Business / Enterprise plan. Tenants without a license row fall back to catalog.Tenants inside the license service.
/// </summary>
public sealed class LicenseTenantPlanProvider(LicenseApplyService licenses) : ITenantPlanProvider
{
    public async Task<TenantPlan> GetPlanAsync(Tenant tenant, CancellationToken ct)
    {
        var current = await licenses.GetCurrentAsync(tenant.Id, ct);
        return current is null ? new TenantPlan(null, false) : new TenantPlan(current.PlanName, current.CanCreateSandbox);
    }
}
