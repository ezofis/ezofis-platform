using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace SaaSApp.MultiTenancy;

/// <summary>
/// Whether a tenant is locked: its trial ended without an upgrade, so it is view only. Background work (SLA timers,
/// retention, email pickup, scheduled reports, agent jobs) skips a locked tenant, the same way the API refuses its
/// writes. The API implements it with the sandbox trial rules (cached for 60 s); other hosts see no tenant as locked.
/// </summary>
public interface ITenantLockCheck
{
    Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default);
}

/// <summary>Default for hosts without the trial rules: no tenant is locked.</summary>
public sealed class NoTenantLockCheck : ITenantLockCheck
{
    public Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default) => Task.FromResult(false);
}

public static class TenantLockCheckExtensions
{
    /// <summary>
    /// The items whose tenant is not locked, in order. Logs the skipped tenants once (Information), not per item.
    /// Each tenant is checked once, however many items it has.
    /// </summary>
    public static async Task<List<T>> WithoutLockedAsync<T>(
        this ITenantLockCheck lockCheck,
        IEnumerable<T> items,
        Func<T, Guid> tenantOf,
        ILogger logger,
        string work,
        CancellationToken cancellationToken = default)
    {
        var locked = new Dictionary<Guid, bool>();
        var kept = new List<T>();
        foreach (var item in items)
        {
            var tenantId = tenantOf(item);
            if (!locked.TryGetValue(tenantId, out var isLocked))
                locked[tenantId] = isLocked = await lockCheck.IsLockedAsync(tenantId, cancellationToken);
            if (!isLocked)
                kept.Add(item);
        }

        var skipped = locked.Where(x => x.Value).Select(x => x.Key).ToList();
        if (skipped.Count > 0)
            logger.LogInformation(
                "{Work}: skipped {Count} tenant(s) whose trial has ended (view only until upgrade): {TenantIds}",
                work, skipped.Count, string.Join(", ", skipped));
        return kept;
    }

    /// <summary>True (and logs once, Information) when the tenant is locked and this run must not do its work.</summary>
    public static async Task<bool> SkipIfLockedAsync(
        this ITenantLockCheck lockCheck,
        Guid tenantId,
        ILogger logger,
        string work,
        CancellationToken cancellationToken = default)
    {
        if (!await lockCheck.IsLockedAsync(tenantId, cancellationToken))
            return false;
        logger.LogInformation(
            "{Work}: skipped tenant {TenantId}, its trial has ended (view only until upgrade).", work, tenantId);
        return true;
    }

    /// <summary>
    /// For a Hangfire job about one tenant: true (and logs once) when that tenant is locked, so the job returns without
    /// doing its work (and without failing, so Hangfire does not retry it). The lock check comes from its own scope.
    /// </summary>
    public static async Task<bool> SkipIfTenantLockedAsync(
        this IServiceScopeFactory scopes,
        Guid tenantId,
        ILogger logger,
        string work,
        CancellationToken cancellationToken = default)
    {
        using var scope = scopes.CreateScope();
        var lockCheck = scope.ServiceProvider.GetService<ITenantLockCheck>();
        return lockCheck != null && await lockCheck.SkipIfLockedAsync(tenantId, logger, work, cancellationToken);
    }
}
