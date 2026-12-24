using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>Shared step-instance transitions used by move-next and start bootstrap.</summary>
public static class WorkflowStepTransitionHelper
{
    public const string StartProceedReview = "Submit";

    /// <summary>Review recorded on the End row when a finished request is sent back through the workflow.</summary>
    public const string ReinitiateReview = "Re-initiate";

    public static bool IsReinitiateReview(string? review) =>
        string.Equals(review?.Trim(), ReinitiateReview, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// SQL for "this End row means the request is finished". A re-initiated End row stays as history,
    /// but the request is running again.
    /// </summary>
    public static string FinishedEndRowSql(string alias) =>
        $"(UPPER(TRIM(COALESCE({alias}.stage_type, ''))) = 'END' AND COALESCE(TRIM({alias}.review), '') <> '{ReinitiateReview}')";

    /// <summary>Steps from this order on run again; earlier ones keep their history.</summary>
    public static void ReopenStepInstancesFrom(WorkflowInstance instance, int order)
    {
        foreach (var step in instance.StepInstances.Where(s => s.Order >= order))
            step.Reopen();
    }

    /// <summary>AP Agent step only when explicitly defined (not Order=2 fallback).</summary>
    public static WorkflowStep? TryResolveDedicatedApAgentStep(IReadOnlyList<WorkflowStep> orderedSteps) =>
        orderedSteps.FirstOrDefault(IsApAgentStep);

    public static WorkflowStep? ResolveApAgentStep(IReadOnlyList<WorkflowStep> orderedSteps)
    {
        var dedicated = TryResolveDedicatedApAgentStep(orderedSteps);
        if (dedicated != null)
            return dedicated;

        return orderedSteps.FirstOrDefault(s => s.Order == 2);
    }

    public static bool IsApAgentStep(WorkflowStep step) => IsApAgent(step.StageType, step.Name);

    /// <summary>
    /// The old, dedicated AP agent: an AP_AGENT block, or a block of another kind still named "AP Agent". An Agent Builder step
    /// (AGENT) is never it, whatever its name: AP setup calls that step "AP Agent" too, and the old route would skip the agent.
    /// </summary>
    public static bool IsApAgent(string? stageType, string? name) =>
        string.Equals(stageType, "AP_AGENT", StringComparison.OrdinalIgnoreCase)
        || (!AgentStepDetector.IsAgentStageType(stageType)
            && string.Equals(name, "Ap Agent", StringComparison.OrdinalIgnoreCase));

    /// <summary>Designer CONDITION (or legacy RULES) block: the API checks its rules and routes on its own.</summary>
    public static bool IsConditionStep(WorkflowStep step) =>
        step.StepType == StepType.Condition
        || string.Equals(step.StageType?.Trim(), "CONDITION", StringComparison.OrdinalIgnoreCase)
        || string.Equals(step.StageType?.Trim(), "RULES", StringComparison.OrdinalIgnoreCase);

    /// <summary>Designer WORKFLOW_CONNECTOR block: the API starts the connected workflow and moves on by itself.</summary>
    public static bool IsConnectorStep(WorkflowStep step) =>
        string.Equals(step.StageType?.Trim(), WorkflowConnectorJson.BlockType, StringComparison.OrdinalIgnoreCase);

    public static bool IsApproveReview(string? review) =>
        string.Equals(review?.Trim(), "Approve", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Reviews the Python AP Agent posts on move-next. These must advance the AP_AGENT
    /// step to Verifier even when the designer Actions JSON omits matching ProceedAction rows.
    /// </summary>
    public static bool IsApAgentDecisionReview(string? review)
    {
        if (string.IsNullOrWhiteSpace(review))
            return false;

        var normalized = string.Join(
            ' ',
            review.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

        return normalized.Equals("Matched", StringComparison.OrdinalIgnoreCase)
            || normalized.Equals("Partially Matched", StringComparison.OrdinalIgnoreCase)
            || normalized.Equals("Not Matched", StringComparison.OrdinalIgnoreCase)
            || normalized.Equals("Non-Invoice", StringComparison.OrdinalIgnoreCase)
            || normalized.Equals("Non Invoice", StringComparison.OrdinalIgnoreCase)
            || IsApproveReview(normalized);
    }

    public static WorkflowStepInstance? FindStepInstance(WorkflowInstance instance, Guid workflowStepId) =>
        instance.StepInstances.FirstOrDefault(s => s.WorkflowStepId == workflowStepId);

    public static void CompleteStepInstance(WorkflowInstance instance, Guid workflowStepId, Guid userId)
    {
        var si = FindStepInstance(instance, workflowStepId);
        if (si != null && si.Status is StepInstanceStatus.InProgress or StepInstanceStatus.WaitingForApproval)
            si.Complete(userId);
    }

    /// <summary>
    /// Makes the step the ticket's current step and starts it. A step the ticket already went through (finished, failed or skipped)
    /// is reopened first, so a request sent back to it runs it again instead of staying on the step it came from.
    /// Returns true when the step was reopened (a repeat visit), so callers can give that visit its own agent run.
    /// </summary>
    public static bool StartStepInstance(WorkflowInstance instance, Guid workflowStepId)
    {
        var si = FindStepInstance(instance, workflowStepId);
        if (si == null)
            return false;
        var revisit = si.Status is StepInstanceStatus.Completed or StepInstanceStatus.Failed or StepInstanceStatus.Skipped;
        if (revisit)
            si.Reopen();
        if (si.Status == StepInstanceStatus.Pending)
        {
            si.Start();
            instance.SetCurrentStep(si.Id);
        }
        return revisit;
    }
}
