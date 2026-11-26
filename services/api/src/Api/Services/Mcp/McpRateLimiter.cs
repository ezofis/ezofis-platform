using System.Threading.RateLimiting;
using Microsoft.Extensions.Options;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>Which MCP limit refused a call.</summary>
public enum McpLimit
{
    None,
    Key,
    Tenant,
    Destructive
}

/// <summary>
/// MCP limits (design 3.5): calls per key per minute (job status polls count as a tenth), calls per organization per
/// minute, and destructive calls per key per hour. Counted in this API instance's memory, like the playground limit; a
/// shared counter is slice S14 if it is ever needed.
/// </summary>
public sealed class McpRateLimiter : IDisposable
{
    /// <summary>A normal call costs this many permits; a poll costs one, so polls count as a tenth.</summary>
    private const int CallCost = 10;

    private readonly PartitionedRateLimiter<string> _keys;
    private readonly PartitionedRateLimiter<string> _tenants;
    private readonly PartitionedRateLimiter<string> _destructive;

    public McpRateLimiter(IOptions<McpOptions> options)
        : this(options.Value.RateLimitPerMinute, options.Value.TenantRateLimitPerMinute, options.Value.DestructivePerHour,
            TimeSpan.FromMinutes(1), TimeSpan.FromHours(1))
    {
    }

    public McpRateLimiter(int perKeyPerMinute, int perTenantPerMinute, int destructivePerHour, TimeSpan minute, TimeSpan hour)
    {
        PerKeyPerMinute = Math.Max(1, perKeyPerMinute);
        PerTenantPerMinute = Math.Max(1, perTenantPerMinute);
        DestructivePerHour = Math.Max(1, destructivePerHour);
        _keys = Fixed(PerKeyPerMinute * CallCost, minute);
        _tenants = Fixed(PerTenantPerMinute, minute);
        _destructive = Fixed(DestructivePerHour, hour);
    }

    public int PerKeyPerMinute { get; }
    public int PerTenantPerMinute { get; }
    public int DestructivePerHour { get; }

    /// <summary>Takes the permits for one call, or says which limit refused it.</summary>
    public McpLimit TryAcquire(string keyHash, Guid tenantId, McpRoute route)
    {
        using (var lease = _keys.AttemptAcquire(keyHash, route.Poll ? 1 : CallCost))
        {
            if (!lease.IsAcquired)
                return McpLimit.Key;
        }

        using (var lease = _tenants.AttemptAcquire(tenantId.ToString("N")))
        {
            if (!lease.IsAcquired)
                return McpLimit.Tenant;
        }

        if (route.Safety == McpSafety.Destructive)
        {
            using var lease = _destructive.AttemptAcquire(keyHash);
            if (!lease.IsAcquired)
                return McpLimit.Destructive;
        }

        return McpLimit.None;
    }

    private static PartitionedRateLimiter<string> Fixed(int permits, TimeSpan window) =>
        PartitionedRateLimiter.Create<string, string>(key =>
            RateLimitPartition.GetFixedWindowLimiter(key, _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = permits,
                Window = window,
                QueueLimit = 0,
                AutoReplenishment = true
            }));

    public void Dispose()
    {
        _keys.Dispose();
        _tenants.Dispose();
        _destructive.Dispose();
    }
}
