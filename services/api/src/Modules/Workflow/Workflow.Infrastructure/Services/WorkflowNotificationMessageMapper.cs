namespace SaaSApp.Workflow.Infrastructure.Services;

internal static class WorkflowNotificationMessageMapper
{
    public static string SubmittedMessage(string? stageName)
    {
        var stage = stageName?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(stage))
            return "The request has been submitted.";

        if (IsStart(stage))
            return "The request has been initiated";

        if (IsApprove(stage))
            return "The request has been submitted for approval";

        return $"The request has been submitted for {stage}";
    }

    /// <summary>e.g. "Request EXP-2026-103 received for Expense Reimbursement (Approver)".</summary>
    public static string ReceivedMessage(string? workflowName, string? requestNo, Guid instanceId, string? stageName)
    {
        var stage = stageName?.Trim();
        var stagePart = string.IsNullOrWhiteSpace(stage) || IsStart(stage) ? string.Empty : $" ({stage})";
        return $"Request {TicketLabel(requestNo, instanceId)} received{ForWorkflow(workflowName)}{stagePart}";
    }

    /// <summary>e.g. "Request EXP-2026-103 submitted for Expense Reimbursement".</summary>
    public static string RequestedMessage(string? workflowName, string? requestNo, Guid instanceId) =>
        $"Request {TicketLabel(requestNo, instanceId)} submitted{ForWorkflow(workflowName)}";

    /// <summary>
    /// e.g. "Request EXP-2026-103 for Expense Reimbursement has been completed", or "has been rejected"
    /// when the action taken or the end step it reached says so.
    /// </summary>
    public static string CompletedMessage(
        string? workflowName,
        string? requestNo,
        Guid instanceId,
        string? action = null,
        string? endStageName = null)
    {
        var outcome = IsRejection(action) || IsRejection(endStageName) ? "rejected" : "completed";
        return $"Request {TicketLabel(requestNo, instanceId)}{ForWorkflow(workflowName)} has been {outcome}";
    }

    private static bool IsRejection(string? value) =>
        value != null
        && (value.Contains("reject", StringComparison.OrdinalIgnoreCase)
            || value.Contains("disqualif", StringComparison.OrdinalIgnoreCase));

    /// <summary>The ticket's reference number; the short instance id only when there is none.</summary>
    private static string TicketLabel(string? requestNo, Guid instanceId) =>
        string.IsNullOrWhiteSpace(requestNo) ? instanceId.ToString("N")[..8] : requestNo.Trim();

    private static string ForWorkflow(string? workflowName) =>
        string.IsNullOrWhiteSpace(workflowName) ? string.Empty : $" for {workflowName.Trim()}";

    private static bool IsStart(string stage) =>
        string.Equals(stage, "Start", StringComparison.OrdinalIgnoreCase)
        || string.Equals(stage, "START", StringComparison.OrdinalIgnoreCase);

    private static bool IsApprove(string stage) =>
        string.Equals(stage, "approve", StringComparison.OrdinalIgnoreCase)
        || string.Equals(stage, "approver", StringComparison.OrdinalIgnoreCase);
}
