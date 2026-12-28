namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Re-renders a request's number when a Form Column value of its Request Number Format is saved after
/// the start. The sequence number and date parts stay; the old number is kept in
/// <c>workflow.request_number_history</c>. A completed or cancelled request keeps its number.
/// </summary>
/// <remarks>None of these calls throw: a form save must not fail because of its request number.</remarks>
public interface IWorkflowRequestRenumberService
{
    /// <summary>Records what a new request's number was rendered from, so it can be rendered again.</summary>
    Task TrackAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        RequestNumberAllocation allocation,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Brings the number in line with the saved form values. Returns the request's number, or null
    /// when the request is not tracked (its format has no Form Column) or the number could not be read.
    /// </summary>
    Task<string?> RenumberAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default);

    /// <summary>The same for the request(s) whose form is this entry, after the entry was written.</summary>
    Task RenumberForEntryAsync(Guid formEntryId, CancellationToken cancellationToken = default);
}
