using Hangfire;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>Queues the transfer for the delegation's first day (00:00 UTC), or now when it has already started.</summary>
public sealed class WorkflowDelegationTransferScheduler : IWorkflowDelegationTransferScheduler
{
    public void Schedule(Guid tenantId, Guid delegationId, DateOnly fromDate, Guid userId)
    {
        var start = new DateTimeOffset(fromDate.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        if (start > DateTimeOffset.UtcNow)
            BackgroundJob.Schedule<RunWorkflowDelegationTransferJob>(job => job.Execute(tenantId, delegationId, userId), start);
        else
            BackgroundJob.Enqueue<RunWorkflowDelegationTransferJob>(job => job.Execute(tenantId, delegationId, userId));
    }

    public void NotifyDelegates(Guid tenantId, Guid delegationId, IReadOnlyList<Guid> delegateUserIds, Guid userId)
    {
        var ids = delegateUserIds.ToArray();
        BackgroundJob.Enqueue<RunWorkflowDelegationTransferJob>(job => job.Notify(tenantId, delegationId, userId, ids));
    }

    public void ScheduleReturn(Guid tenantId, Guid delegationId, DateOnly? toDate, Guid userId)
    {
        if (toDate is not { } last)
        {
            BackgroundJob.Enqueue<RunWorkflowDelegationTransferJob>(job => job.Return(tenantId, delegationId, userId));
            return;
        }

        // The period includes its last day, so the return runs as the next one starts (UTC).
        var after = new DateTimeOffset(last.AddDays(1).ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
        BackgroundJob.Schedule<RunWorkflowDelegationTransferJob>(job => job.Return(tenantId, delegationId, userId), after);
    }
}

/// <summary>Hangfire entry of a delegation's background work. Transfer and return are safe to run again.</summary>
public sealed class RunWorkflowDelegationTransferJob
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ITenantConnectionStringResolver _connectionStringResolver;
    private readonly ILogger<RunWorkflowDelegationTransferJob> _logger;

    public RunWorkflowDelegationTransferJob(
        IServiceScopeFactory scopeFactory,
        ITenantConnectionStringResolver connectionStringResolver,
        ILogger<RunWorkflowDelegationTransferJob> logger)
    {
        _scopeFactory = scopeFactory;
        _connectionStringResolver = connectionStringResolver;
        _logger = logger;
    }

    [AutomaticRetry(Attempts = 3)]
    [JobDisplayName("Delegation transfer · {1}")]
    public Task Execute(Guid tenantId, Guid delegationId, Guid userId) => RunAsync(
        tenantId, userId,
        services => services.GetRequiredService<IWorkflowDelegationTransferService>().TransferAsync(tenantId, delegationId));

    [AutomaticRetry(Attempts = 3)]
    [JobDisplayName("Delegation return · {1}")]
    public Task Return(Guid tenantId, Guid delegationId, Guid userId) => RunAsync(
        tenantId, userId,
        services => services.GetRequiredService<IWorkflowDelegationTransferService>().ReturnAsync(tenantId, delegationId));

    [AutomaticRetry(Attempts = 0)]
    [JobDisplayName("Delegation notice · {1}")]
    public Task Notify(Guid tenantId, Guid delegationId, Guid userId, Guid[] delegateUserIds) => RunAsync(
        tenantId, userId, async services =>
        {
            var delegation = await services.GetRequiredService<IWorkflowDelegationService>().GetAsync(tenantId, delegationId);
            if (delegation is { IsDraft: false, IsEnded: false })
                await services.GetRequiredService<WorkflowDelegationMailService>()
                    .NotifyDelegatedAsync(delegation, delegateUserIds, CancellationToken.None);
        });

    private async Task RunAsync(Guid tenantId, Guid userId, Func<IServiceProvider, Task> work)
    {
        if (await _scopeFactory.SkipIfTenantLockedAsync(tenantId, _logger, "Delegation transfer job"))
            return;

        var connectionString = await _connectionStringResolver.GetConnectionStringAsync(tenantId);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException($"Tenant connection string not found for {tenantId:D}.");

        using var scope = _scopeFactory.CreateScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
        services.GetRequiredService<JobExecutionContext>().Set(tenantId, userId);
        try
        {
            await work(services);
        }
        finally
        {
            services.GetRequiredService<JobExecutionContext>().Clear();
        }
    }
}
