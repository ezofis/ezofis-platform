using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Workflows;

public enum AgentDecision
{
    /// <summary>Move the ticket along <see cref="AgentRouteDecision.Review"/>.</summary>
    Route,

    /// <summary>Leave the ticket on the node; the engine comments why and marks the job failed.</summary>
    Stop,
}

/// <summary>
/// What the engine does with a finished run. <c>Review</c> is the <c>ProceedAction</c> label of the chosen outgoing rule (passed to
/// <c>MoveToNextStepCommand.Review</c>); <c>TargetActivityId</c> is set only when the label alone would not reach the chosen rule's target
/// (two rules with the same label), so the rule id the designer picked always wins over label matching.
/// </summary>
public sealed record AgentRouteDecision(
    AgentDecision Decision,
    string? RuleId,
    string? Review,
    string? TargetActivityId,
    string Reason,
    bool ViaFailurePolicy);

/// <summary>
/// Outcome -> outgoing rule routing for the Agent node. Pure: no I/O, so every row of the routing table is unit tested.
/// Nothing here guesses from label text: an outcome is routed only through <c>agentNode.outcomes[outcome]</c> (a rule id);
/// an outcome with no rule, or a rule id that no longer exists on the step, goes to the failure policy.
/// </summary>
public static class AgentOutcomeRouter
{
    public static AgentRouteDecision Resolve(
        AgentNodeSettings settings,
        WorkflowStep step,
        IReadOnlyList<WorkflowStep>? allSteps,
        AgentRunEnvelope run)
    {
        var actions = WorkflowStepActionsHelper.ParseActions(step.ActionsJson);

        if (string.Equals(run.Status, AgentRunStatuses.Failed, StringComparison.OrdinalIgnoreCase))
            return FailurePolicyRoute(settings, step, allSteps, actions, $"The agent run failed ({run.Error ?? "no detail"}).");

        if (!AgentRunStatuses.IsFinished(run.Status))
            return Stop($"The agent run is not finished (status {run.Status}).");

        var outcome = run.Outcome?.Trim();
        if (string.IsNullOrEmpty(outcome))
            return FailurePolicyRoute(settings, step, allSteps, actions, "The agent run finished without an outcome.");

        // Low confidence on an otherwise routed success goes to review, when the node has somewhere to send it.
        if (string.Equals(run.Status, AgentRunStatuses.Succeeded, StringComparison.OrdinalIgnoreCase)
            && !(TryFindOutcomeRule(settings, outcome, out var mappedRule)
                 && string.Equals(mappedRule, settings.OnFailed?.RuleId, StringComparison.OrdinalIgnoreCase)) // already headed to the review route
            && BelowReviewThreshold(settings, run, out var confidence))
        {
            var review = FailurePolicyRoute(settings, step, allSteps, actions, $"Confidence {confidence:0.##} is below the review threshold {settings.Scoring!.ReviewBelow:0.##}.");
            if (review.Decision == AgentDecision.Route)
                return review;
            // No review route: keep the agent's own outcome rather than stranding a good result.
        }

        if (!TryFindOutcomeRule(settings, outcome, out var ruleId))
            return FailurePolicyRoute(settings, step, allSteps, actions, $"The outcome '{outcome}' is not connected to a route on this node.");

        var routed = ForRule(ruleId, step, allSteps, actions, viaFailurePolicy: false);
        return routed ?? FailurePolicyRoute(settings, step, allSteps, actions, $"The route for outcome '{outcome}' (rule {ruleId}) no longer exists on this step.");
    }

    /// <summary>The failure policy's route (<c>route_to_review</c> / exhausted <c>retry</c>) or a stop.</summary>
    public static AgentRouteDecision FailurePolicyRoute(
        AgentNodeSettings settings,
        WorkflowStep step,
        IReadOnlyList<WorkflowStep>? allSteps,
        IReadOnlyList<WorkflowStepActionDto> actions,
        string reason)
    {
        var policy = settings.OnFailed?.Policy ?? AgentFailurePolicies.RouteToReview;
        if (!string.Equals(policy, AgentFailurePolicies.Stop, StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(settings.OnFailed?.RuleId))
        {
            var routed = ForRule(settings.OnFailed!.RuleId!, step, allSteps, actions, viaFailurePolicy: true, reason);
            if (routed != null)
                return routed;
            return Stop($"{reason} The failure route (rule {settings.OnFailed.RuleId}) no longer exists on this step.");
        }

        return Stop(reason);
    }

    private static AgentRouteDecision Stop(string reason) =>
        new(AgentDecision.Stop, null, null, null, reason, ViaFailurePolicy: true);

    private static bool BelowReviewThreshold(AgentNodeSettings settings, AgentRunEnvelope run, out double confidence)
    {
        confidence = 0;
        var scoring = settings.Scoring;
        if (scoring?.ReviewBelow is not { } threshold || string.IsNullOrWhiteSpace(scoring.ConfidencePath) || run.Output is not { } output)
            return false;
        if (!AgentOutputPath.TryGetDouble(output, scoring.ConfidencePath!, out confidence))
            return false;
        return confidence < threshold;
    }

    private static bool TryFindOutcomeRule(AgentNodeSettings settings, string outcome, out string ruleId)
    {
        ruleId = string.Empty;
        foreach (var (key, value) in settings.Outcomes)
        {
            if (string.Equals(key?.Trim(), outcome, StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(value))
            {
                ruleId = value.Trim();
                return true;
            }
        }

        return false;
    }

    private static AgentRouteDecision? ForRule(
        string ruleId,
        WorkflowStep step,
        IReadOnlyList<WorkflowStep>? allSteps,
        IReadOnlyList<WorkflowStepActionDto> actions,
        bool viaFailurePolicy,
        string? reason = null)
    {
        var rule = actions.FirstOrDefault(a => string.Equals(a.Id?.Trim(), ruleId.Trim(), StringComparison.OrdinalIgnoreCase));
        if (rule == null || string.IsNullOrWhiteSpace(rule.ProceedAction))
            return null;

        var label = rule.ProceedAction!.Trim();
        var target = AmbiguousTarget(rule, label, step, allSteps, actions);
        return new AgentRouteDecision(AgentDecision.Route, rule.Id, label, target, reason ?? $"Routed by rule {rule.Id} ({label}).", viaFailurePolicy);
    }

    /// <summary>
    /// The label alone can reach another rule's target when two rules share a label (or fall into the same Approve/Reject bucket). When that is
    /// so, the chosen rule's own target is named explicitly. Fan-out to a connector block on the same label keeps working: the explicit target is
    /// only added when the label would NOT lead to the chosen rule's target.
    /// </summary>
    private static string? AmbiguousTarget(
        WorkflowStepActionDto rule,
        string label,
        WorkflowStep step,
        IReadOnlyList<WorkflowStep>? allSteps,
        IReadOnlyList<WorkflowStepActionDto> actions)
    {
        if (string.IsNullOrWhiteSpace(rule.ToBlockId))
            return null;

        if (allSteps != null)
        {
            var byLabel = WorkflowStepActionsHelper.ResolveNextStepByReview(step, label, allSteps);
            var wanted = WorkflowStepActionsHelper.ResolveStepByBlockId(allSteps, rule.ToBlockId);
            if (wanted == null || byLabel?.Id == wanted.Id)
                return null;
            return AgentStepDetector.ActivityIdOf(wanted);
        }

        var sameLabel = actions.Where(a => WorkflowStepActionsHelper.ReviewMatchesProceedAction(label, a.ProceedAction)).ToList();
        if (sameLabel.Count > 1 && !ReferenceEquals(sameLabel[0], rule) && sameLabel[0].Id != rule.Id)
            return rule.ToBlockId.Trim();
        return null;
    }
}
