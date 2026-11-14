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
}
