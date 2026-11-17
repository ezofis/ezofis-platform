namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Who was involved in which stage of a request, from its transaction history.</summary>
public interface IWorkflowStageActorService
{
    /// <summary>
    /// The stage (activity) ids this user was involved in on the request: assigned to it (directly, as one of
    /// several users, or as a member of the assigned group), actioned it, or raised the request (start
    /// stage). End blocks are left out.
    /// </summary>
    Task<IReadOnlyList<string>> ListInvolvedActivityIdsAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        Guid userId,
        CancellationToken cancellationToken = default);
}
