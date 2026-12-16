using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Sandbox;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Playground;

/// <summary>Where a key lives: the organization's environment and whether keys may be made and used there.</summary>
/// <param name="Environment"><see cref="TenantEnvironment.Sandbox"/> or <see cref="TenantEnvironment.Live"/>.</param>
/// <param name="KeysAllowed">False in a Live App that is neither paid nor on an open trial: its keys (API, MCP, MCP sign-in) don't work.</param>
/// <param name="Blocked">The reason, safe to show, when <paramref name="KeysAllowed"/> is false.</param>
public sealed record PlaygroundKeyPlan(string Environment, string SubscriptionStatus, bool KeysAllowed, string? Blocked)
{
    public const string BlockedCode = "live_needs_plan";

    public const string BlockedMessage =
        "Live API keys need a paid plan. Test with your Sandbox, or buy a plan in EZOFIS (Settings > License) to use Live keys.";
}

/// <summary>
/// The Sandbox/Live rule for playground and MCP keys: a Sandbox may always use keys, a Live App while its 7-day trial is
/// open (status trial, <see cref="Tenant.TrialEndsAtUtc"/> still ahead, not locked) and once it is paid
/// (<see cref="TenantSubscriptionStatus.Paid"/>). An App created before <see cref="SandboxOptions.TrialAppsCreatedFromUtc"/>
/// was never on the 7-day trial (the trial lock skips it too), so it counts as upgraded. When the trial is over without a plan the App gets
/// <see cref="PlaygroundKeyPlan.BlockedCode"/>, both when a key is made and on every call with an existing key. Cached
/// per organization for one minute, so buying a plan opens (and the trial ending closes) Live keys within a minute.
/// </summary>
public interface IPlaygroundPlanGate
{
    Task<PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default);
}

public sealed class PlaygroundPlanGate(
    IDbContextFactory<CatalogDbContext> catalog, IMemoryCache cache, IOptions<SandboxOptions> sandboxOptions) : IPlaygroundPlanGate
{
    private static readonly TimeSpan CacheTime = TimeSpan.FromMinutes(1);

    public async Task<PlaygroundKeyPlan> GetAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        var cacheKey = "playground-plan:" + tenantId;
        if (cache.TryGetValue(cacheKey, out PlaygroundKeyPlan? cached) && cached is not null)
            return cached;

        await using var db = await catalog.CreateDbContextAsync(cancellationToken);
        var tenant = await db.Tenants.AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Environment, t.SubscriptionStatus, t.TrialEndsAtUtc, t.LockedAtUtc, t.CreatedAtUtc })
            .FirstOrDefaultAsync(cancellationToken);

        var olderApp = tenant is not null && tenant.CreatedAtUtc < sandboxOptions.Value.TrialAppsCreatedFromUtc;
        var plan = Decide(tenant?.Environment, tenant?.SubscriptionStatus, tenant?.TrialEndsAtUtc, tenant?.LockedAtUtc, DateTime.UtcNow, olderApp);
        cache.Set(cacheKey, plan, CacheTime);
        return plan;
    }

    /// <summary>
    /// The rule itself (no database): Sandbox always; Live when paid, or on a trial that is still open (an end date
    /// after <paramref name="nowUtc"/> and no lock), or when it is an older App (<paramref name="olderApp"/>: made before
    /// the 7-day trial began, so never on it). A trial with no end date is not counted as open. An unknown organization
    /// counts as a new Live App.
    /// </summary>
    public static PlaygroundKeyPlan Decide(
        string? environment, string? subscriptionStatus,
        DateTime? trialEndsAtUtc = null, DateTime? lockedAtUtc = null, DateTime? nowUtc = null, bool olderApp = false)
    {
        var env = string.Equals(environment, TenantEnvironment.Sandbox, StringComparison.OrdinalIgnoreCase)
            ? TenantEnvironment.Sandbox
            : TenantEnvironment.Live;
        var status = string.IsNullOrWhiteSpace(subscriptionStatus) ? TenantSubscriptionStatus.Trial : subscriptionStatus.Trim().ToLowerInvariant();
        var trialOpen = status == TenantSubscriptionStatus.Trial
                        && lockedAtUtc is null
                        && trialEndsAtUtc is { } end && end > (nowUtc ?? DateTime.UtcNow);
        var allowed = env == TenantEnvironment.Sandbox || status == TenantSubscriptionStatus.Paid || trialOpen || olderApp;
        return new PlaygroundKeyPlan(env, status, allowed, allowed ? null : PlaygroundKeyPlan.BlockedMessage);
    }
}
