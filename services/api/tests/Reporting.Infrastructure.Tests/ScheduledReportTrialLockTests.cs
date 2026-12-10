using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.MultiTenancy;
using SaaSApp.Reporting.Infrastructure.Jobs;

namespace SaaSApp.Reporting.Infrastructure.Tests;

/// <summary>A scheduled report is not delivered for a tenant whose trial has ended (locked); an active one still runs.</summary>
public sealed class ScheduledReportTrialLockTests
{
    private static readonly Guid Locked = Guid.Parse("10000000-0000-0000-0000-000000000001");
    private static readonly Guid Active = Guid.Parse("20000000-0000-0000-0000-000000000002");

    private sealed class FakeLock : ITenantLockCheck
    {
        public Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult(tenantId == Locked);
    }

    /// <summary>Records lookups and finds no database, so the job stops right after it.</summary>
    private sealed class RecordingResolver : ITenantConnectionStringResolver
    {
        public List<Guid> Calls { get; } = [];

        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default)
        {
            Calls.Add(tenantId);
            return Task.FromResult<string?>(null);
        }
    }

    private static (RunScheduledReportJob Job, RecordingResolver Resolver) Create()
    {
        var resolver = new RecordingResolver();
        var scopes = new ServiceCollection()
            .AddSingleton<ITenantLockCheck, FakeLock>()
            .BuildServiceProvider()
            .GetRequiredService<IServiceScopeFactory>();
        return (new RunScheduledReportJob(scopes, resolver, NullLogger<RunScheduledReportJob>.Instance), resolver);
    }

    [Fact]
    public async Task Locked_tenant_gets_no_report()
    {
        var (job, resolver) = Create();

        await job.Execute(Locked, Guid.NewGuid(), null);

        Assert.Empty(resolver.Calls);
    }

    [Fact]
    public async Task Active_tenant_report_still_runs()
    {
        var (job, resolver) = Create();

        await job.Execute(Active, Guid.NewGuid(), null);

        Assert.Equal([Active], resolver.Calls);
    }
}
