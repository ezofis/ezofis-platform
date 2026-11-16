using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using WorkflowEntity = SaaSApp.Workflow.Domain.Entities.Workflow;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// P2-B routing table: run outcome -> rule id (settings.outcomes) -> the rule's ProceedAction label (passed as Review). Never guessed from text.
/// Uses the committed RFQ clone excerpt (rule ids and labels exactly as the designer stores them).
/// </summary>
public sealed class AgentOutcomeRouterTests
{
    private static AgentRouteDecision Resolve(string activityId, AgentRunEnvelope run, AgentNodeSettings? settings = null)
    {
        var steps = RfqSteps();
        var step = steps.First(s => s.ActivityId == activityId);
        return AgentOutcomeRouter.Resolve(settings ?? Node(activityId), step, steps, run);
    }

    // ---- every outcome of the Qualify node, from the real envelope fixtures

    [Theory]
    [InlineData("ftl-qualify.qualify", "r_qualify", "Qualify")]
    [InlineData("ftl-qualify.needs_review", "r_needs_review", "Needs review")]
    [InlineData("ftl-qualify.disqualify", "r_disqualify", "DisQualify")]
    public void Qualify_outcomes_route_through_their_rule_id_to_the_rule_label(string envelope, string ruleId, string label)
    {
        var d = Resolve("act_qualify", Envelope(envelope));
        Assert.Equal(AgentDecision.Route, d.Decision);
        Assert.Equal(ruleId, d.RuleId);
        Assert.Equal(label, d.Review);
        Assert.Null(d.TargetActivityId);
        Assert.False(d.ViaFailurePolicy);
    }

    [Fact]
    public void Review_status_with_a_mapped_outcome_routes_like_that_outcome()
    {
        var d = Resolve("act_qualify", Envelope("ftl-qualify.review-after-repairs"));
        Assert.Equal(AgentDecision.Route, d.Decision);
        Assert.Equal("r_needs_review", d.RuleId);
        Assert.Equal("Needs review", d.Review);
        Assert.False(d.ViaFailurePolicy);
    }

    [Fact]
    public void Review_status_with_an_unmapped_outcome_goes_to_the_failure_route()
    {
        var node = Node("act_qualify");
        var settings = node with { Outcomes = node.Outcomes.Where(kv => kv.Key != "NEEDS_REVIEW").ToDictionary(kv => kv.Key, kv => kv.Value) };
        var d = Resolve("act_qualify", Envelope("ftl-qualify.review-after-repairs"), settings);
        Assert.Equal(AgentDecision.Route, d.Decision);
        Assert.Equal("r_needs_review", d.RuleId); // onFailed.ruleId
        Assert.True(d.ViaFailurePolicy);
        Assert.Contains("NEEDS_REVIEW", d.Reason);
    }

    // ---- Document Preparation: needs_ocr / failed route by the node's outcome map to the review rule (no OCR in Phase 2)

    [Theory]
    [InlineData("document-preparation.prepared", "r_prep_ready", "Ready")]
    [InlineData("document-preparation.partial", "r_prep_ready", "Ready")]
    [InlineData("document-preparation.needs_ocr", "r_prep_review", "Needs review")]
    [InlineData("document-preparation.nothing-readable", "r_prep_review", "Needs review")]
    public void Document_preparation_outcomes_including_needs_ocr_follow_the_node_outcome_map(string envelope, string ruleId, string label)
    {
        var run = Envelope(envelope);
        Assert.Equal(AgentRunStatuses.Succeeded, run.Status);
        var d = Resolve("act_prep", run);
        Assert.Equal(ruleId, d.RuleId);
        Assert.Equal(label, d.Review);
        Assert.False(d.ViaFailurePolicy);
    }

    // ---- unrouted outcome = failure policy

    [Fact]
    public void An_outcome_without_a_rule_goes_to_the_failure_policy_route_and_says_why()
    {
        var run = Envelope("ftl-qualify.qualify") with { Outcome = "SOMETHING_NEW" };
        var d = Resolve("act_qualify", run);
        Assert.Equal(AgentDecision.Route, d.Decision);
        Assert.True(d.ViaFailurePolicy);
        Assert.Equal("r_needs_review", d.RuleId);
        Assert.Contains("SOMETHING_NEW", d.Reason);
    }

    [Fact]
    public void An_unrouted_outcome_with_policy_stop_leaves_the_ticket_on_the_node()
    {
        var node = Node("act_qualify");
        var settings = node with { OnFailed = node.OnFailed with { Policy = AgentFailurePolicies.Stop } };
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify") with { Outcome = "SOMETHING_NEW" }, settings);
        Assert.Equal(AgentDecision.Stop, d.Decision);
        Assert.Null(d.Review);
    }

    [Fact]
    public void An_outcome_whose_rule_id_no_longer_exists_on_the_step_falls_back_to_the_failure_route()
    {
        var node = Node("act_qualify");
        var outcomes = new Dictionary<string, string>(node.Outcomes) { ["QUALIFY"] = "r_deleted" };
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify"), node with { Outcomes = outcomes });
        Assert.True(d.ViaFailurePolicy);
        Assert.Equal("r_needs_review", d.RuleId);
        Assert.Contains("r_deleted", d.Reason);
    }

    [Fact]
    public void A_succeeded_run_without_any_outcome_is_a_failure()
    {
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify") with { Outcome = null });
        Assert.True(d.ViaFailurePolicy);
    }

    [Fact]
    public void Outcome_names_match_case_insensitively()
    {
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify") with { Outcome = "qualify" });
        Assert.Equal("r_qualify", d.RuleId);
    }

    // ---- failure policies

    [Theory]
    [InlineData(AgentFailurePolicies.RouteToReview, true)]
    [InlineData(AgentFailurePolicies.Retry, true)] // exhausted retries end at the failure route
    [InlineData(AgentFailurePolicies.Stop, false)]
    public void Failed_run_follows_the_policy(string policy, bool routes)
    {
        var node = Node("act_qualify");
        var d = Resolve("act_qualify", Envelope("ftl-qualify.failed"), node with { OnFailed = node.OnFailed with { Policy = policy } });
        Assert.Equal(routes ? AgentDecision.Route : AgentDecision.Stop, d.Decision);
        if (routes)
        {
            Assert.Equal("r_needs_review", d.RuleId);
            Assert.Equal("Needs review", d.Review);
            Assert.True(d.ViaFailurePolicy);
        }
        else
        {
            Assert.Contains("model_timeout", d.Reason);
        }
    }

    [Fact]
    public void Failure_route_policy_without_a_rule_id_stops()
    {
        var node = Node("act_qualify");
        var d = Resolve("act_qualify", Envelope("ftl-qualify.failed"), node with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.RouteToReview } });
        Assert.Equal(AgentDecision.Stop, d.Decision);
    }

    [Fact]
    public void Failure_route_with_a_deleted_rule_stops()
    {
        var node = Node("act_qualify");
        var d = Resolve("act_qualify", Envelope("ftl-qualify.failed"), node with { OnFailed = node.OnFailed with { RuleId = "r_gone" } });
        Assert.Equal(AgentDecision.Stop, d.Decision);
        Assert.Contains("r_gone", d.Reason);
    }

    [Fact]
    public void A_run_that_is_still_running_is_never_routed()
    {
        Assert.Equal(AgentDecision.Stop, Resolve("act_qualify", Envelope("ftl-qualify.running")).Decision);
    }

    // ---- confidence threshold

    [Fact]
    public void Confidence_below_the_review_threshold_sends_a_qualify_to_review()
    {
        // fixture qualify confidence 0.92; node reviewBelow 0.6 -> raise the bar so the run is below it
        var node = Node("act_qualify");
        var settings = node with { Scoring = node.Scoring! with { ReviewBelow = 0.95 } };
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify"), settings);
        Assert.Equal("r_needs_review", d.RuleId);
        Assert.True(d.ViaFailurePolicy);
        Assert.Contains("below the review threshold", d.Reason);
    }

    [Fact]
    public void Confidence_above_the_threshold_keeps_the_agents_outcome()
    {
        Assert.Equal("r_qualify", Resolve("act_qualify", Envelope("ftl-qualify.qualify")).RuleId);
    }

    [Fact]
    public void Low_confidence_without_a_review_route_keeps_the_outcome_instead_of_stranding_the_ticket()
    {
        var node = Node("act_qualify");
        var settings = node with { Scoring = node.Scoring! with { ReviewBelow = 0.95 }, OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Stop } };
        var d = Resolve("act_qualify", Envelope("ftl-qualify.qualify"), settings);
        Assert.Equal(AgentDecision.Route, d.Decision);
        Assert.Equal("r_qualify", d.RuleId);
        Assert.False(d.ViaFailurePolicy);
    }

    // ---- duplicate labels

    private static (WorkflowStep Step, IReadOnlyList<WorkflowStep> All, AgentNodeSettings Node) TwoRulesSameLabel(string secondTargetStageType = "INTERNAL_ACTOR")
    {
        var wf = WorkflowEntity.Create(Guid.NewGuid(), "w", null, TriggerType.Manual, Guid.NewGuid());
        var actions = """
            [{"Id":"r_a","ProceedAction":"Review","ToBlockId":"t_a"},
             {"Id":"r_b","ProceedAction":"Review","ToBlockId":"t_b"},
             {"Id":"r_x","ProceedAction":"Reject","ToBlockId":"t_x"}]
            """;
        var agent = WorkflowStep.Create(wf.Id, "Agent", StepType.Automated, 2, activityId: "agent", stageType: "AGENT", actionsJson: actions);
        var ta = WorkflowStep.Create(wf.Id, "A", StepType.Manual, 3, activityId: "t_a", stageType: "INTERNAL_ACTOR");
        var tb = WorkflowStep.Create(wf.Id, "B", StepType.Manual, 4, activityId: "t_b", stageType: secondTargetStageType);
        var tx = WorkflowStep.Create(wf.Id, "X", StepType.Manual, 5, activityId: "t_x", stageType: "END");
        var node = new AgentNodeSettings
        {
            AgentSlug = "any",
            Outcomes = new Dictionary<string, string> { ["FIRST"] = "r_a", ["SECOND"] = "r_b", ["NO"] = "r_x" },
            OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.RouteToReview, RuleId = "r_a" },
        };
        return (agent, new[] { agent, ta, tb, tx }, node);
    }

    private static AgentRunEnvelope Ok(string outcome) => new() { RunId = Guid.NewGuid().ToString("D"), Agent = "any", Status = AgentRunStatuses.Succeeded, Outcome = outcome };

    [Fact]
    public void Two_rules_with_the_same_label_the_first_needs_no_explicit_target()
    {
        var (step, all, node) = TwoRulesSameLabel();
        var d = AgentOutcomeRouter.Resolve(node, step, all, Ok("FIRST"));
        Assert.Equal("r_a", d.RuleId);
        Assert.Equal("Review", d.Review);
        Assert.Null(d.TargetActivityId); // the label alone reaches t_a
    }

    [Fact]
    public void Two_rules_with_the_same_label_the_second_names_its_own_target_so_the_rule_id_wins_over_the_label()
    {
        var (step, all, node) = TwoRulesSameLabel();
        var d = AgentOutcomeRouter.Resolve(node, step, all, Ok("SECOND"));
        Assert.Equal("r_b", d.RuleId);
        Assert.Equal("Review", d.Review);
        Assert.Equal("t_b", d.TargetActivityId);
    }

    [Fact]
    public void Duplicate_label_resolution_without_the_step_list_uses_the_label_position()
    {
        var (step, _, node) = TwoRulesSameLabel();
        Assert.Null(AgentOutcomeRouter.Resolve(node, step, null, Ok("FIRST")).TargetActivityId);
        Assert.Equal("t_b", AgentOutcomeRouter.Resolve(node, step, null, Ok("SECOND")).TargetActivityId);
    }

    [Fact]
    public void A_label_in_another_bucket_is_not_confused_with_the_duplicates()
    {
        var (step, all, node) = TwoRulesSameLabel();
        var d = AgentOutcomeRouter.Resolve(node, step, all, Ok("NO"));
        Assert.Equal("r_x", d.RuleId);
        Assert.Equal("Reject", d.Review);
        Assert.Null(d.TargetActivityId);
    }

    [Fact]
    public void Connector_fan_out_on_the_same_label_keeps_the_label_route_when_it_already_reaches_the_chosen_target()
    {
        // Same label to a connector AND a real step: label routing follows the real step (and starts the connector). Choosing the real step's rule
        // must not add an explicit target (that would skip the connector fan-out).
        var wf = WorkflowEntity.Create(Guid.NewGuid(), "w", null, TriggerType.Manual, Guid.NewGuid());
        var agent = WorkflowStep.Create(wf.Id, "Agent", StepType.Automated, 1, activityId: "agent", stageType: "AGENT",
            actionsJson: """[{"Id":"r_c","ProceedAction":"Submit","ToBlockId":"conn"},{"Id":"r_u","ProceedAction":"Submit","ToBlockId":"user"}]""");
        var conn = WorkflowStep.Create(wf.Id, "C", StepType.Manual, 2, activityId: "conn", stageType: "WORKFLOW_CONNECTOR");
        var user = WorkflowStep.Create(wf.Id, "U", StepType.Manual, 3, activityId: "user", stageType: "INTERNAL_ACTOR");
        var node = new AgentNodeSettings { AgentSlug = "x", Outcomes = new() { ["GO"] = "r_u" } };
        var d = AgentOutcomeRouter.Resolve(node, agent, new[] { agent, conn, user }, Ok("GO"));
        Assert.Equal("r_u", d.RuleId);
        Assert.Null(d.TargetActivityId);
    }
}
