using WorkflowEntity = SaaSApp.Workflow.Domain.Entities.Workflow;
using SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow;

namespace SaaSApp.Workflow.Application.Contracts;

public sealed record MjbUsAgentJobArgs(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    string BlobPath,
    string FileName,
    string? FromEmail,
    string? Subject,
    string? ReceivedAt,
    string? MessageId,
    string? RepositoryId = null,
    string? FormId = null,
    int Attempt = 0);

public interface IMjbUsAgentJobClient
{
    Task<string> EnqueueAsync(MjbUsAgentJobArgs args, CancellationToken cancellationToken = default);

    /// <summary>
    /// Runs the job again from the step in <see cref="MjbUsAgentJobArgs.ActivityId"/> after <paramref name="delay"/>
    /// (at once when zero). <paramref name="label"/> is the progress message shown while it waits.
    /// </summary>
    Task<string> ScheduleAsync(
        MjbUsAgentJobArgs args,
        TimeSpan delay,
        string label,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Retry button of the Agent Activity report: runs the MJB request again from the agent step where it stopped
/// (Classification, OCR or FTP). Uses what the earlier steps saved, so the email is not needed again.
/// </summary>
public interface IMjbUsAgentRetryService
{
    /// <summary>Queues the retry and returns the job id. Throws <see cref="InvalidOperationException"/> when the request cannot be retried.</summary>
    Task<string> RetryAsync(Guid workflowId, Guid instanceId, Guid? actorUserId, CancellationToken cancellationToken = default);
}

public interface IMjbUsAgentPipelineService
{
    Task ExecuteAsync(MjbUsAgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default);
}

/// <summary>
/// MJB_US email start: store the attachment under monitor/Ramco_mjb, fill the mail
/// fields, start the ticket, and enqueue classification.
/// </summary>
public interface IMjbUsMailWorkflowStarter
{
    Task<StartWorkflowCommandResult> StartAsync(
        WorkflowEntity workflow,
        byte[] attachmentBytes,
        string fileName,
        string? contentType,
        string? fromEmail,
        string? subject,
        DateTime? receivedAtUtc,
        string? messageId,
        CancellationToken cancellationToken = default);
}
