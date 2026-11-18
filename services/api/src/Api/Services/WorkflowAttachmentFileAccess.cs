using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>
/// Opening a request's attachment from the request page. Repository folder security is private by
/// default (no policy = only admins and explicit grants), so the people working on a request could
/// not open its enclosures unless someone also added them to folder security. Here the request
/// decides instead: the user may open the file when they can open the request's workflow (the same
/// check the request pages rely on; dynamic assignees are granted it when a task reaches them) and
/// the file is attached to that request. Any other file still needs repository security.
/// </summary>
public static class WorkflowAttachmentFileAccess
{
    /// <summary>
    /// True when the signed-in user can open <paramref name="workflowId"/> and the item is one of the
    /// attachments of <paramref name="instanceId"/> (any version row, including files a connector
    /// shared with a sub-process). Loading the attachments is only done after the workflow check.
    /// </summary>
    public static async Task<bool> CanOpenAsync(
        IWorkflowSecurityService security,
        Func<CancellationToken, Task<IReadOnlyList<WorkflowAttachmentRowDto>>> loadAttachments,
        Guid? userId,
        Guid workflowId,
        Guid instanceId,
        Guid repositoryId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        if (userId is not { } uid || workflowId == Guid.Empty || instanceId == Guid.Empty || itemId == Guid.Empty)
            return false;

        if (!await security.CanAccessWorkflowAsync(workflowId, uid, cancellationToken))
            return false;

        var attachments = await loadAttachments(cancellationToken);
        return attachments.Any(a =>
            a.WorkflowInstanceId == instanceId
            && a.ItemId == itemId
            // Older rows have no repository id; when it is there it must be this repository.
            && (a.RepositoryId is null || a.RepositoryId == repositoryId));
    }
}
