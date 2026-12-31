using Hangfire;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>Queues a Classification step run (Hangfire) and registers its progress row. Same shape as <see cref="WorkflowPromptAgentStepJobClient"/>.</summary>
public sealed class WorkflowClassificationStepJobClient : IWorkflowClassificationStepJobClient
{
    private readonly IApAgentJobProgressService _progress;
    private readonly ITenantDisplayResolver _tenantDisplay;

    public WorkflowClassificationStepJobClient(IApAgentJobProgressService progress, ITenantDisplayResolver tenantDisplay)
    {
        _progress = progress;
        _tenantDisplay = tenantDisplay;
    }

    public async Task<string> EnqueueAsync(WorkflowClassificationStepJobArgs args, CancellationToken cancellationToken = default)
    {
        var tenantDisplay = await _tenantDisplay.ResolveAsync(args.TenantId, cancellationToken);
        var jobId = BackgroundJob.Enqueue<RunWorkflowClassificationStepJob>(job => job.Execute(tenantDisplay, args, null));
        await _progress.RegisterQueuedAsync(
            jobId,
            args.TenantId,
            args.WorkflowId,
            args.InstanceId,
            cancellationToken,
            $"{WorkflowClassificationStep.StatusLabel} queued");
        return jobId;
    }
}
