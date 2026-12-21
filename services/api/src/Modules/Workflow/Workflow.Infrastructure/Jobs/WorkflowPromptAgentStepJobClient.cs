using Hangfire;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>Queues a Prompt agent step run (Hangfire) and registers its progress row. Same shape as <see cref="WorkflowFtpStepJobClient"/>.</summary>
public sealed class WorkflowPromptAgentStepJobClient : IWorkflowPromptAgentStepJobClient
{
    private readonly IApAgentJobProgressService _progress;
    private readonly ITenantDisplayResolver _tenantDisplay;

    public WorkflowPromptAgentStepJobClient(IApAgentJobProgressService progress, ITenantDisplayResolver tenantDisplay)
    {
        _progress = progress;
        _tenantDisplay = tenantDisplay;
    }

    public async Task<string> EnqueueAsync(WorkflowPromptAgentStepJobArgs args, CancellationToken cancellationToken = default)
    {
        var tenantDisplay = await _tenantDisplay.ResolveAsync(args.TenantId, cancellationToken);
        var jobId = BackgroundJob.Enqueue<RunWorkflowPromptAgentStepJob>(job => job.Execute(tenantDisplay, args, null));
        await _progress.RegisterQueuedAsync(
            jobId,
            args.TenantId,
            args.WorkflowId,
            args.InstanceId,
            cancellationToken,
            $"{WorkflowPromptAgentStep.StatusLabel} queued");
        return jobId;
    }
}
