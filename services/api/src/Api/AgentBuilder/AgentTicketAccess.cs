using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Who may read or re-run the Agent node runs of a ticket: the Agent Builder action is not enough (every role has it by default), the
/// caller must also be able to open the ticket's workflow, the same check the other workflow endpoints rely on.
/// </summary>
public static class AgentTicketAccess
{
    /// <summary>True when the user is signed in and unrestricted or granted this workflow.</summary>
    public static async Task<bool> CanOpenAsync(IWorkflowSecurityService security, Guid? userId, Guid workflowId, CancellationToken cancellationToken) =>
        userId is { } id && await security.CanAccessWorkflowAsync(workflowId, id, cancellationToken);
}
