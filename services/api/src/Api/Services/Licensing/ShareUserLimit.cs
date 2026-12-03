namespace SaaSApp.Api.Services.Licensing;

/// <summary>"Add to user list" on a share creates a user, so it follows the same Starter limit as the Users page.</summary>
public static class ShareUserLimit
{
    /// <summary>An error message when no further user fits the plan; otherwise null.</summary>
    public static async Task<string?> CheckAsync(
        LicenseApplyService licenses,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        var license = await licenses.GetCurrentAsync(tenantId, cancellationToken);
        if (license is { Plan: SaaSApp.Catalog.Entities.LicensePlanCode.Starter, MaxUsers: > 0 }
            && license.UsersInUse >= license.MaxUsers)
        {
            return $"The Starter plan includes up to {license.MaxUsers} users. Remove a user or upgrade your plan to add more.";
        }

        return null;
    }
}
