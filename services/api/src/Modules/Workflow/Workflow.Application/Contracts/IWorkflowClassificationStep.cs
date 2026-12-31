using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Hangfire args of one Classification step (stage type <c>DOCUMENT_CLASSIFICATION</c>) run for one ticket.</summary>
public sealed record WorkflowClassificationStepJobArgs(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    string? FormId = null);

/// <summary>Queues a Classification step run and registers its progress row.</summary>
public interface IWorkflowClassificationStepJobClient
{
    Task<string> EnqueueAsync(WorkflowClassificationStepJobArgs args, CancellationToken cancellationToken = default);
}

/// <summary>
/// Asks EZOFIS Decide which of the step's categories the ticket's file or form fields belong to, saves the answer on the ticket and
/// moves the ticket along that category's route (or the Other / Unsure route).
/// </summary>
public interface IWorkflowClassificationStepService
{
    Task ExecuteAsync(WorkflowClassificationStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Which steps are Classification steps. The type is not <c>CLASSIFICATION_AGENT</c>: that is the older step the MJB pipeline runs.
/// </summary>
public static class WorkflowClassificationStep
{
    public const string StageType = "DOCUMENT_CLASSIFICATION";
    public const string StatusLabel = "Classification";

    public static bool IsClassificationStep(WorkflowStep? step) =>
        step != null && string.Equals(step.StageType?.Trim(), StageType, StringComparison.OrdinalIgnoreCase);
}
