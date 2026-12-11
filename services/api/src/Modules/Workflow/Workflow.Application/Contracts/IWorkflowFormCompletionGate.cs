namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// The request's own (first) form as sent with an action: it counts together with what is already stored.
/// </summary>
/// <param name="FormId">The request's form, when the caller already knows it.</param>
/// <param name="FormEntryId">The request's form entry, when the caller already knows it.</param>
/// <param name="FormDataJson">The field values sent with the action (a JSON object), or null.</param>
public sealed record WorkflowSubmittedForm(string? FormId = null, Guid? FormEntryId = null, string? FormDataJson = null);

/// <summary>
/// Multi-form stage option "Must complete" (<c>formAccess[].mustComplete</c>): the stage can't approve until the form's
/// required fields are filled. Reject, Forward, Return, Cancel, Hold, Resume and Save are never blocked.
/// </summary>
public interface IWorkflowFormCompletionGate
{
    /// <summary>
    /// A message for the user when a form <paramref name="activityId"/> must complete still has an empty required field;
    /// null when nothing blocks <paramref name="action"/>.
    /// </summary>
    /// <param name="activityId">The stage's designer block id.</param>
    /// <param name="stepName">The step's name, for designs whose block is only matched by name.</param>
    Task<string?> GetIncompleteFormMessageAsync(
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? action,
        Guid userId,
        WorkflowSubmittedForm? submitted = null,
        string? stepName = null,
        CancellationToken cancellationToken = default);
}

/// <summary>An action was refused because a form the stage must complete has empty required fields.</summary>
public sealed class WorkflowFormIncompleteException(string message) : InvalidOperationException(message);
