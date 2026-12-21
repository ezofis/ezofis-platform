using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Hangfire args of one Prompt agent step (stage type <c>PROMPT_AGENT</c>) run for one ticket.</summary>
public sealed record WorkflowPromptAgentStepJobArgs(
    Guid TenantId,
    Guid UserId,
    Guid WorkflowId,
    Guid InstanceId,
    string ActivityId,
    string? FormId = null);

/// <summary>Queues a Prompt agent step run and registers its progress row.</summary>
public interface IWorkflowPromptAgentStepJobClient
{
    Task<string> EnqueueAsync(WorkflowPromptAgentStepJobArgs args, CancellationToken cancellationToken = default);
}

/// <summary>
/// Runs the coded Prompt agent (agents <c>/chat</c>, intent <c>prompt</c>) on the ticket's file with the prompt saved for this
/// tenant, workflow and step, saves the answer on the ticket and moves the ticket on by the answer.
/// </summary>
public interface IWorkflowPromptAgentStepService
{
    Task ExecuteAsync(WorkflowPromptAgentStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default);
}

/// <summary>Which steps are Prompt agent steps.</summary>
public static class WorkflowPromptAgentStep
{
    public const string StageType = "PROMPT_AGENT";
    public const string StatusLabel = "Prompt agent";

    public static bool IsPromptAgentStep(WorkflowStep? step) =>
        step != null && string.Equals(step.StageType?.Trim(), StageType, StringComparison.OrdinalIgnoreCase);
}
