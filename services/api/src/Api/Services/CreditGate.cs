using SaaSApp.Api.Services.Licensing;
using SaaSApp.Billing.Application.Contracts;
using SaaSApp.Catalog.Entities;
using SaaSApp.SharedKernel.Billing;

namespace SaaSApp.Api.Services;

/// <summary>
/// Hard block at 0 credits for metered workspaces. Reads the same allocation row the charge uses, so the gate and
/// the charge agree. A missing allocation row (e.g. before the monthly top-up runs) or a failed read lets the
/// action through: blocking a whole workspace on a data gap would be worse than one uncharged action.
/// </summary>
public sealed class CreditGate(ICreditService credits, LicenseApplyService licenses, ILogger<CreditGate> logger) : ICreditGate
{
    public async Task<bool> HasCreditsAsync(Guid tenantId, int needed = 1, CancellationToken cancellationToken = default)
    {
        try
        {
            var license = await licenses.GetCurrentAsync(tenantId, cancellationToken);
            if (license is not null && string.Equals(license.CreditMode, LicenseCreditMode.FairUsage, StringComparison.OrdinalIgnoreCase))
                return true;

            var balance = await credits.GetAvailableCreditAsync(tenantId, cancellationToken);
            if (balance is null)
                return true;

            return balance.Value >= Math.Max(1, needed);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Credit check failed for tenant {TenantId}; allowing the action", tenantId);
            return true;
        }
    }
}
