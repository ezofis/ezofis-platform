using Microsoft.Extensions.Configuration;
using Npgsql;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class TenantBatchRunnerTests
{
    private static List<TenantBatchItem> Tenants(int count) =>
        Enumerable.Range(1, count)
            .Select(i => new TenantBatchItem(
                new Guid(i, 0, 0, new byte[8]), "T" + i, "Host=db.local;Database=t" + i + ";Username=u;Password=" + Guid.NewGuid().ToString("N")))
            .ToList();

    private static TenantBatchRunner Runner(List<TimeSpan>? delays = null, int maxRetries = 3) =>
        new(new TenantBatchOptions { PauseBetweenTenantsMs = 200, MaxRetries = maxRetries, RetryBaseDelayMs = 1000 },
            (span, _) =>
            {
                delays?.Add(span);
                return Task.CompletedTask;
            });

    private static PostgresException TooManyConnections() =>
        new("too many connections", "FATAL", "FATAL", "53300");

    [Fact]
    public async Task Tenants_AreProcessedOneAtATime_WithAPauseBetween()
    {
        var delays = new List<TimeSpan>();
        var running = 0;
        var maxRunning = 0;
        var order = new List<string?>();

        var summary = await Runner(delays).RunAsync<string>(Tenants(5), async (t, _, _) =>
        {
            var now = Interlocked.Increment(ref running);
            maxRunning = Math.Max(maxRunning, now);
            await Task.Yield();
            await Task.Delay(2);
            order.Add(t.Name);
            Interlocked.Decrement(ref running);
            return "ok";
        }, CancellationToken.None);

        Assert.Equal(1, maxRunning);
        Assert.Equal(["T1", "T2", "T3", "T4", "T5"], order);
        Assert.Equal(4, delays.Count(d => d == TimeSpan.FromMilliseconds(200)));
        Assert.Equal(5, summary.Processed);
        Assert.Equal(0, summary.Failed);
    }

    [Fact]
    public async Task TooManyConnections_IsRetriedWithBackoff_ThenSucceeds()
    {
        var delays = new List<TimeSpan>();
        var calls = 0;

        var summary = await Runner(delays).RunAsync<string>(Tenants(1), (_, _, _) =>
        {
            calls++;
            if (calls < 3)
                throw TooManyConnections();
            return Task.FromResult<string?>("ok");
        }, CancellationToken.None);

        Assert.Equal(3, calls);
        Assert.Equal(1, summary.Retried);
        Assert.Equal(0, summary.Failed);
        Assert.Equal(1, summary.Succeeded);
        Assert.Equal(3, summary.Outcomes[0].Attempts);
        Assert.Equal([TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2)], delays);
    }

    [Fact]
    public async Task PersistentTooManyConnections_GivesUpAfterThreeRetries_AndTheLoopContinues()
    {
        var calls = new Dictionary<string, int>();

        var summary = await Runner().RunAsync<string>(Tenants(3), (t, _, _) =>
        {
            calls[t.Name!] = calls.GetValueOrDefault(t.Name!) + 1;
            if (t.Name == "T2")
                throw TooManyConnections();
            return Task.FromResult<string?>("ok");
        }, CancellationToken.None);

        Assert.Equal(4, calls["T2"]); // first try + 3 retries
        Assert.Equal(1, calls["T1"]);
        Assert.Equal(1, calls["T3"]);
        Assert.Equal(3, summary.Processed);
        Assert.Equal(2, summary.Succeeded);
        Assert.Equal(1, summary.Failed);
        Assert.Equal(1, summary.Retried);
        Assert.Equal("53300", summary.Outcomes[1].Error!.SqlState);
        Assert.Equal(nameof(PostgresException), summary.Outcomes[1].Error!.Type);
    }

    [Fact]
    public async Task OtherErrors_AreRecordedWithoutRetry_AndNeverCarryConnectionDetails()
    {
        var secret = Guid.NewGuid().ToString("N");
        var calls = 0;

        var summary = await Runner().RunAsync<string>(Tenants(2), (t, cs, _) =>
        {
            if (t.Name == "T1")
            {
                calls++;
                throw new InvalidOperationException("bad Host=db.local;Password=" + secret + "; end");
            }
            return Task.FromResult<string?>("ok");
        }, CancellationToken.None);

        Assert.Equal(1, calls);
        Assert.Equal(0, summary.Retried);
        Assert.Equal(1, summary.Failed);
        Assert.Equal(1, summary.Succeeded);
        var error = summary.Outcomes[0].Error!;
        Assert.Equal(nameof(InvalidOperationException), error.Type);
        Assert.DoesNotContain(secret, error.Message);
        Assert.DoesNotContain("db.local", error.Message);
    }

    [Fact]
    public async Task EachTenant_GetsItsOwnConnectionStringWithPoolingOff()
    {
        var seen = new List<string>();
        await Runner().RunAsync<string>(Tenants(2), (_, cs, _) =>
        {
            seen.Add(cs);
            return Task.FromResult<string?>("ok");
        }, CancellationToken.None);

        Assert.All(seen, cs => Assert.False(new NpgsqlConnectionStringBuilder(cs).Pooling));
    }

    [Fact]
    public void IsTransient_RecognisesPoolExhaustionInAnInnerException()
    {
        var inner = new InvalidOperationException("The connection pool has been exhausted, either raise 'Max Pool Size'");
        Assert.True(TenantBatchRunner.IsTransientConnectionError(new Exception("outer", inner)));
        Assert.False(TenantBatchRunner.IsTransientConnectionError(new InvalidOperationException("syntax")));
    }

    [Fact]
    public void OnlyTenantIds_AreParsed()
    {
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();

        Assert.True(TenantBatchRunner.TryParseTenantIds($"{a}, {b} ,{a}", out var ids, out _));
        Assert.Equal(2, ids!.Count);
        Assert.Contains(a, ids);

        Assert.True(TenantBatchRunner.TryParseTenantIds("", out var none, out _));
        Assert.Null(none);

        Assert.False(TenantBatchRunner.TryParseTenantIds($"{a},nope", out _, out var invalid));
        Assert.Equal("nope", invalid);
    }

    [Fact]
    public void Options_ComeFromConfigurationWithDefaults()
    {
        var defaults = TenantBatchOptions.From(null);
        Assert.Equal(200, defaults.PauseBetweenTenantsMs);
        Assert.Equal(3, defaults.MaxRetries);

        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AdminTenantRun:PauseBetweenTenantsMs"] = "750" })
            .Build();
        Assert.Equal(750, TenantBatchOptions.From(config).PauseBetweenTenantsMs);
    }
}
