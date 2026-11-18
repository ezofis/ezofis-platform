using System.Threading.RateLimiting;
using Microsoft.Extensions.Configuration;

namespace SaaSApp.Api.Services.Playground;

/// <summary>
/// Calls per key per minute (<c>Playground:RateLimitPerMinute</c>, default 60). Counted in this API instance's memory,
/// which is enough for one container; a scaled-out API would need a shared (Redis) counter.
/// </summary>
public sealed class PlaygroundRateLimiter : IDisposable
{
    public const int DefaultPerMinute = 60;

    private readonly PartitionedRateLimiter<string> _limiter;

    public PlaygroundRateLimiter(IConfiguration configuration)
        : this(int.TryParse(configuration["Playground:RateLimitPerMinute"], out var perMinute) ? perMinute : DefaultPerMinute,
            TimeSpan.FromMinutes(1))
    {
    }

    public PlaygroundRateLimiter(int permitsPerWindow, TimeSpan window)
    {
        PermitsPerWindow = Math.Max(1, permitsPerWindow);
        _limiter = PartitionedRateLimiter.Create<string, string>(keyHash =>
            RateLimitPartition.GetFixedWindowLimiter(keyHash, _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = PermitsPerWindow,
                Window = window,
                QueueLimit = 0,
                AutoReplenishment = true
            }));
    }

    public int PermitsPerWindow { get; }

    /// <summary>True when the key may make one more call now.</summary>
    public bool TryAcquire(string keyHash)
    {
        using var lease = _limiter.AttemptAcquire(keyHash);
        return lease.IsAcquired;
    }

    public void Dispose() => _limiter.Dispose();
}
