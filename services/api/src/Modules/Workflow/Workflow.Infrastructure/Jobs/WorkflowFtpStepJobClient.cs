using Hangfire;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>Queues an FTP step upload (Hangfire) and registers its progress row. Same shape as <see cref="MjbUsAgentJobClient"/>.</summary>
public sealed class WorkflowFtpStepJobClient : IWorkflowFtpStepJobClient
{
    private readonly IApAgentJobProgressService _progress;
    private readonly ITenantDisplayResolver _tenantDisplay;

    public WorkflowFtpStepJobClient(IApAgentJobProgressService progress, ITenantDisplayResolver tenantDisplay)
    {
        _progress = progress;
        _tenantDisplay = tenantDisplay;
    }

    public Task<string> EnqueueAsync(WorkflowFtpStepJobArgs args, CancellationToken cancellationToken = default) =>
        ScheduleAsync(args, TimeSpan.Zero, $"{WorkflowFtpStep.StatusLabel} queued", cancellationToken);

    public async Task<string> ScheduleAsync(
        WorkflowFtpStepJobArgs args,
        TimeSpan delay,
        string label,
        CancellationToken cancellationToken = default)
    {
        var tenantDisplay = await _tenantDisplay.ResolveAsync(args.TenantId, cancellationToken);
        var jobId = delay > TimeSpan.Zero
            ? BackgroundJob.Schedule<RunWorkflowFtpStepJob>(job => job.Execute(tenantDisplay, args, null), delay)
            : BackgroundJob.Enqueue<RunWorkflowFtpStepJob>(job => job.Execute(tenantDisplay, args, null));
        await _progress.RegisterQueuedAsync(
            jobId,
            args.TenantId,
            args.WorkflowId,
            args.InstanceId,
            cancellationToken,
            label);
        return jobId;
    }
}
