namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Step option "Document e-Sign": a designated signer must sign an attachment before acting on
/// the step (Approve, Submit, ...). Reject, Forward, Return and Cancel never need a signature.
/// </summary>
public interface IWorkflowAttachmentSignGate
{
    /// <summary>
    /// A message for the user when they must still sign before taking <paramref name="action"/>
    /// on <paramref name="activityId"/>; null when nothing blocks the action.
    /// </summary>
    Task<string?> GetMissingSignatureMessageAsync(
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? action,
        Guid userId,
        CancellationToken cancellationToken = default);
}
