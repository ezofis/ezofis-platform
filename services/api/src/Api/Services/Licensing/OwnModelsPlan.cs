using SaaSApp.Catalog.Entities;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>Whether a tenant's license includes its own AI models.</summary>
public interface IOwnModelsPlan
{
    Task<bool> IsIncludedAsync(Guid tenantId, CancellationToken cancellationToken);
}

/// <summary>Own AI models come with an Enterprise license that is active or in grace.</summary>
public sealed class LicenseOwnModelsPlan(LicenseApplyService licenses) : IOwnModelsPlan
{
    public async Task<bool> IsIncludedAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var current = await licenses.GetCurrentAsync(tenantId, cancellationToken);
        return current is
        {
            Plan: LicensePlanCode.Enterprise,
            Status: LicenseSubscriptionStatus.Active or LicenseSubscriptionStatus.Grace,
        };
    }
}
