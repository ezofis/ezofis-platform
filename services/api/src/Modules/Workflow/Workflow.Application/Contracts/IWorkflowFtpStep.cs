using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Hangfire args of one FTP step (stage type <c>FTP_AGENT</c>) upload for one ticket. <paramref name="Attempt"/> is 0 for the
/// first run and counts the automatic tries after a failed upload.
/// </summary>
public sealed record WorkflowFtpStepJobArgs(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    string? FormId = null,
    int Attempt = 0);

/// <summary>Queues the FTP step upload (now, or later for an automatic retry) and registers its progress row.</summary>
public interface IWorkflowFtpStepJobClient
{
    Task<string> EnqueueAsync(WorkflowFtpStepJobArgs args, CancellationToken cancellationToken = default);

    Task<string> ScheduleAsync(WorkflowFtpStepJobArgs args, TimeSpan delay, string label, CancellationToken cancellationToken = default);
}

/// <summary>Uploads the ticket's file and the extracted data over the connection set on the FTP step, then moves the ticket on.</summary>
public interface IWorkflowFtpStepService
{
    Task ExecuteAsync(WorkflowFtpStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default);
}

/// <summary>Which steps are FTP steps.</summary>
public static class WorkflowFtpStep
{
    public const string StatusLabel = "FTP upload";

    public static bool IsFtpStep(WorkflowStep? step) =>
        step != null
        && (string.Equals(step.StageType?.Trim(), "FTP_AGENT", StringComparison.OrdinalIgnoreCase)
            || string.Equals(step.StageType?.Trim(), "FTP", StringComparison.OrdinalIgnoreCase));
}
