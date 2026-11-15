using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Generic Agent Builder step (Phase 2): block type / stage type <c>AGENT</c>, configured by <c>Settings.agentNode</c>.
/// Deliberately matches the stage type only (never the step name) and never the legacy FTL / AP agent stage types,
/// so the legacy detectors (<see cref="FtlAgentStepDetector"/>, AP_AGENT) keep their exact behaviour.
/// </summary>
public static class AgentStepDetector
{
    public const string StageType = "AGENT";

    /// <summary>Customer-facing job label in ap-agent/jobs.</summary>
    public const string StatusLabel = "Agent";

    public static bool IsAgentStageType(string? stageType) =>
        string.Equals(stageType?.Trim(), StageType, StringComparison.OrdinalIgnoreCase);

    public static bool IsAgentStep(WorkflowStep? step) =>
        step != null && IsAgentStageType(step.StageType);

    /// <summary>The activity id the engine uses for a step (designer block id, or the step id when none).</summary>
    public static string ActivityIdOf(WorkflowStep step) =>
        !string.IsNullOrWhiteSpace(step.ActivityId) ? step.ActivityId!.Trim() : step.Id.ToString("D");

    /// <summary>
    /// The Agent step to queue right after a manual/auto start. The start bootstrap submits the START step and moves the ticket on by
    /// itself, so the step to run is the one the ticket is on NOW (its current step instance), which may be the second step. Falls back
    /// to the first step when no current step instance is known. Returns null when that step is not an Agent step. Exactly one step is
    /// ever returned, so a workflow whose first step is an Agent step is queued once, never twice.
    /// </summary>
    public static WorkflowStep? StepToQueueOnStart(IReadOnlyList<WorkflowStep> orderedSteps, WorkflowInstance instance)
    {
        var currentStepId = instance.StepInstances
            .FirstOrDefault(s => s.Id == instance.CurrentStepInstanceId)?.WorkflowStepId;
        var step = currentStepId is Guid id
            ? orderedSteps.FirstOrDefault(s => s.Id == id)
            : null;
        step ??= orderedSteps.FirstOrDefault();
        return IsAgentStep(step) ? step : null;
    }
}
