using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>The "Must complete" check for the act routes that work on a step instance (approve, actions).</summary>
public static class WorkflowStepFormCompletion
{
    /// <exception cref="WorkflowFormIncompleteException">A form the step must complete has empty required fields.</exception>
    public static async Task EnsureStepFormsCompleteAsync(
        this IWorkflowFormCompletionGate? gate,
        IWorkflowRepository repository,
        WorkflowInstance instance,
        WorkflowStepInstance stepInstance,
        string action,
        Guid userId,
        CancellationToken cancellationToken)
    {
        if (gate is null)
            return;
        var workflow = await repository.GetByIdWithStepsAsync(instance.WorkflowId, cancellationToken);
        var step = workflow?.Steps.FirstOrDefault(s => s.Id == stepInstance.WorkflowStepId);
        if (step is null)
            return;

        var activityId = string.IsNullOrWhiteSpace(step.ActivityId) ? step.Id.ToString("D") : step.ActivityId.Trim();
        var message = await gate.GetIncompleteFormMessageAsync(
            instance.WorkflowId, instance.Id, activityId, action, userId, stepName: step.Name, cancellationToken: cancellationToken);
        if (message != null)
            throw new WorkflowFormIncompleteException(message);
    }
}
