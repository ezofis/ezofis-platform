namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// "Start a sub-workflow for each table row" (block setting <c>rowSubWorkflow</c>): after a step's
/// action, every row of the chosen table that matches the condition starts one linked request in the
/// chosen workflow. A row that already started one (same row key) is skipped, so running it again is safe.
/// </summary>
public interface IWorkflowRowSubWorkflowService
{
    /// <summary>Starts the missing sub-requests for the block's matching rows.</summary>
    /// <returns>How many sub-requests were started, and the rows that could not be started.</returns>
    Task<WorkflowRowSubWorkflowResult> RunAsync(
        Guid tenantId,
        Guid userId,
        Guid workflowId,
        Guid processId,
        string? blockId,
        CancellationToken cancellationToken = default);
}

public sealed record WorkflowRowSubWorkflowResult(int Started, int Skipped, IReadOnlyList<string> Errors);
