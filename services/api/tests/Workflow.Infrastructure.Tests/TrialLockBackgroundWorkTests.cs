using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Jobs;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// A tenant whose trial has ended (locked) gets no background work: SLA timers, AI insights, agent and WatchFox jobs,
/// email pickup. An active tenant still gets it.
/// </summary>
public sealed class TrialLockBackgroundWorkTests
{
    private static readonly Guid Locked = Guid.Parse("10000000-0000-0000-0000-000000000001");
    private static readonly Guid Active = Guid.Parse("20000000-0000-0000-0000-000000000002");

    private sealed class FakeLock(params Guid[] locked) : ITenantLockCheck
    {
        public List<Guid> Checked { get; } = [];

        public Task<bool> IsLockedAsync(Guid tenantId, CancellationToken cancellationToken = default)
        {
            Checked.Add(tenantId);
            return Task.FromResult(locked.Contains(tenantId));
        }
    }

    /// <summary>Records lookups and finds no database, so a job that gets past the lock stops right there.</summary>
    private sealed class RecordingResolver : ITenantConnectionStringResolver
    {
        public List<Guid> Calls { get; } = [];

        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default)
        {
            Calls.Add(tenantId);
            return Task.FromResult<string?>(null);
        }
    }

    private static (IServiceScopeFactory Scopes, FakeLock Lock, RecordingResolver Resolver) Services()
    {
        var lockCheck = new FakeLock(Locked);
        var resolver = new RecordingResolver();
        var services = new ServiceCollection();
        services.AddSingleton<ITenantLockCheck>(lockCheck);
        services.AddSingleton<ITenantConnectionStringResolver>(resolver);
        services.AddScoped<ITenantConnectionProvider, TenantConnectionProvider>();
        services.AddScoped<JobExecutionContext>();
        return (services.BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(), lockCheck, resolver);
    }

    /// <summary>True when the job went past the lock: it looked up the tenant database or failed further on.</summary>
    private static async Task<bool> RanAsync(Func<Task> run, RecordingResolver resolver)
    {
        try
        {
            await run();
        }
        catch (Exception)
        {
            return true;
        }
        return resolver.Calls.Count > 0;
    }

    [Fact]
    public async Task Sla_pass_skips_a_locked_tenant_and_keeps_an_active_one()
    {
        var tenants = new List<(Guid Id, string Name)> { (Locked, "Ended trial"), (Active, "Paid") };

        var kept = await WorkflowSlaBackgroundService.UnlockedTenantsAsync(
            new FakeLock(Locked), tenants, NullLogger.Instance, CancellationToken.None);

        Assert.Equal([(Active, "Paid")], kept);
    }

    [Fact]
    public async Task Insight_worker_skips_a_locked_tenant()
    {
        var (scopes, _, resolver) = Services();
        var worker = new WorkflowInsightWorker(new WorkflowInsightQueue(), scopes, NullLogger<WorkflowInsightWorker>.Instance);

        await worker.RunAsync(
            new WorkflowInsightGenerateRequest(Locked, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "start"),
            CancellationToken.None);

        Assert.Empty(resolver.Calls);
    }

    [Fact]
    public async Task Insight_worker_runs_for_an_active_tenant()
    {
        var (scopes, _, resolver) = Services();
        var worker = new WorkflowInsightWorker(new WorkflowInsightQueue(), scopes, NullLogger<WorkflowInsightWorker>.Instance);

        await Assert.ThrowsAsync<InvalidOperationException>(() => worker.RunAsync(
            new WorkflowInsightGenerateRequest(Active, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "start"),
            CancellationToken.None));

        Assert.Equal([Active], resolver.Calls);
    }

    public static TheoryData<string> Jobs() =>
    [
        "agent", "ap-agent", "ftl-agent", "mjb-agent", "master-file-import", "quantics-sync", "watchfox-invoice", "watchfox-enquiry",
    ];

    private static Func<Task> Job(string kind, Guid tenantId, IServiceScopeFactory scopes, ITenantConnectionStringResolver resolver)
    {
        var id = Guid.NewGuid();
        var config = new ConfigurationBuilder().Build();
        var watchFox = MsOptions.Create(new WatchFoxOptions());
        return kind switch
        {
            "agent" => () => new RunAgentJob(scopes, resolver, NullLogger<RunAgentJob>.Instance)
                .Execute("t", new AgentJobArgs(tenantId, id, id, id, "a"), null),
            "ap-agent" => () => new RunApAgentPythonJob(scopes, resolver, NullLogger<RunApAgentPythonJob>.Instance)
                .Execute("t", new ApAgentPythonJobArgs(tenantId, id, id, id, "{}"), null),
            "ftl-agent" => () => new RunFtlAgentJob(scopes, resolver, NullLogger<RunFtlAgentJob>.Instance)
                .Execute("t", new FtlAgentJobArgs(tenantId, id, id, id, "a", "quote"), null),
            "mjb-agent" => () => new RunMjbUsAgentJob(scopes, resolver, NullLogger<RunMjbUsAgentJob>.Instance)
                .Execute("t", new MjbUsAgentJobArgs(tenantId, id, id, id, "a", "blob", "f.pdf", null, null, null, null), null),
            "master-file-import" => () => new RunMasterFileImportPythonJob(scopes, resolver, NullLogger<RunMasterFileImportPythonJob>.Instance)
                .Execute("t", new MasterFileImportPythonJobArgs(tenantId, id, 1, 1, "{}"), null),
            "quantics-sync" => () => new RunQuanticsFormSyncJob(scopes, resolver, NullLogger<RunQuanticsFormSyncJob>.Instance)
                .Execute("t", new QuanticsFormSyncJobArgs(tenantId, id, id, id), null),
            "watchfox-invoice" => () => new RunWatchFoxInvoiceJob(scopes, resolver, null!, watchFox, config,
                    NullLogger<RunWatchFoxInvoiceJob>.Instance, null!)
                .Execute(new WatchFoxInvoiceJobArgs("k", tenantId, id, "f.pdf", null, null, null, null, null, null), null),
            "watchfox-enquiry" => () => new RunWatchFoxEnquiryJob(scopes, resolver, null!, watchFox, config, null!,
                    NullLogger<RunWatchFoxEnquiryJob>.Instance)
                .Execute(new WatchFoxEnquiryJobArgs("k", tenantId, id, "m.eml", null, null, null, null, null, null), null),
            _ => throw new ArgumentOutOfRangeException(nameof(kind)),
        };
    }

    [Theory]
    [MemberData(nameof(Jobs))]
    public async Task Job_returns_without_running_for_a_locked_tenant(string kind)
    {
        var (scopes, lockCheck, resolver) = Services();

        await Job(kind, Locked, scopes, resolver)();

        Assert.Equal([Locked], lockCheck.Checked);
        Assert.Empty(resolver.Calls);
    }

    [Theory]
    [MemberData(nameof(Jobs))]
    public async Task Job_runs_for_an_active_tenant(string kind)
    {
        var (scopes, lockCheck, resolver) = Services();

        Assert.True(await RanAsync(Job(kind, Active, scopes, resolver), resolver));
        Assert.Equal([Active], lockCheck.Checked);
    }

    [Fact]
    public async Task Locked_mailbox_poll_claims_new_emails_without_starting_anything()
    {
        var handled = new HashSet<string> { "old" };
        var claimed = new List<string>();

        var ignored = await EmailIngestService.IgnoreNewMessagesAsync(
            ["old", "new-1", "new-2", "new-1"],
            key => Task.FromResult(handled.Contains(key)),
            key =>
            {
                claimed.Add(key);
                return Task.CompletedTask;
            });

        Assert.Equal(2, ignored);
        Assert.Equal(["new-1", "new-2"], claimed);
    }

    [Fact]
    public async Task Lock_filter_checks_each_tenant_once_and_keeps_order()
    {
        var lockCheck = new FakeLock(Locked);
        var items = new[] { (Active, 1), (Locked, 2), (Active, 3), (Locked, 4) };

        var kept = await lockCheck.WithoutLockedAsync(items, x => x.Item1, NullLogger.Instance, "test");

        Assert.Equal([(Active, 1), (Active, 3)], kept);
        Assert.Equal([Active, Locked], lockCheck.Checked);
    }
}
