namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Reassigns the open workflow inbox task to a guest user invited via file share.
/// </summary>
public interface IWorkflowInboxShareAssignmentService
{
  /// <summary>
  /// Points the open legacy transaction (and mailbox inbox row) at the guest user
  /// so they can verify/approve after first login.
  /// </summary>
  /// <param name="action">
  /// Inbox <c>action</c> flag: 1 = show verify/approve (default), 0 = hide action buttons.
  /// </param>
  Task<WorkflowInboxShareAssignmentResult> AssignOpenInboxToUserAsync(
      Guid workflowInstanceId,
      Guid guestUserId,
      Guid modifiedByUserId,
      int action = 1,
      CancellationToken cancellationToken = default);

  /// <summary>
  /// Share access changed: when <paramref name="userId"/> holds the open task, re-syncs its inbox row with the
  /// new <paramref name="action"/> flag (1 = can act, 0 = view only). Returns false when they don't hold it.
  /// </summary>
  Task<bool> UpdateOpenInboxActionAsync(
      Guid workflowInstanceId,
      Guid userId,
      int action,
      CancellationToken cancellationToken = default);

  /// <summary>
  /// Share removed: when <paramref name="heldByUserId"/> still holds the open task, gives it back to
  /// <paramref name="returnToUserId"/> (the person who shared it). Returns false when nothing moved.
  /// </summary>
  Task<bool> ReturnOpenInboxAsync(
      Guid workflowInstanceId,
      Guid heldByUserId,
      Guid returnToUserId,
      CancellationToken cancellationToken = default);

  /// <summary>Workflow name and request number (e.g. REQ-12) of the ticket, for the share email.</summary>
  Task<WorkflowShareTicketInfo?> GetTicketInfoAsync(
      Guid workflowInstanceId,
      CancellationToken cancellationToken = default);
}

public sealed record WorkflowShareTicketInfo(string WorkflowName, string? RequestNo);

public sealed record WorkflowInboxShareAssignmentResult(
    Guid WorkflowId,
    Guid WorkflowInstanceId,
    int TransactionId,
    string? ActivityId,
    Guid GuestUserId,
    bool InboxAssigned);
