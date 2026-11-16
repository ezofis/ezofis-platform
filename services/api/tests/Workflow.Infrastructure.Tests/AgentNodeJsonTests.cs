using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using WorkflowEntity = SaaSApp.Workflow.Domain.Entities.Workflow;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>P2-B: the node-settings reader on the committed contract fixtures, the stage mapping and detector coexistence with the legacy detectors.</summary>
public sealed class AgentNodeJsonTests
{
    [Fact]
    public void ReadAll_finds_both_agent_nodes_of_the_rfq_excerpt_and_ignores_other_blocks()
    {
        var all = WorkflowAgentNodeJson.ReadAll(RfqWorkflowJson());
        Assert.Equal(new[] { "act_prep", "act_qualify" }, all.Keys.OrderBy(k => k).ToArray());
        Assert.Equal("document-preparation", all["act_prep"].AgentSlug);
        Assert.Equal("ftl-qualify", all["act_qualify"].AgentSlug);
    }

    [Fact]
    public void Qualify_node_reads_every_part_of_the_contract()
    {
        var n = Node("act_qualify");
        Assert.Equal(AgentVersionPolicies.Pinned, n.VersionPolicy);
        Assert.Equal(1, n.PinnedVersion);
        Assert.Equal(300, n.TimeoutSec);
        Assert.Equal("act_prep", n.Inputs!.Steps!["prep"]);
        Assert.Equal("ticket.subject", n.Inputs.Fields!["subject"]);
        Assert.Equal(JsonValueKind.String, n.Inputs.Attachments!.Value.ValueKind);
        Assert.Equal(7, n.Form!.Mapping.Count);
        Assert.Equal("table", n.Form.Mapping.First(m => m.Path == "matched_items").Kind);
        Assert.Equal(4, n.Form.Mapping.First(m => m.Path == "matched_items").Columns!.Count);
        Assert.Equal(new[] { "ctl_company", "ctl_project" }, n.Form.ProtectedFields);
        Assert.Equal("r_qualify", n.Outcomes["QUALIFY"]);
        Assert.Equal(AgentFailurePolicies.RouteToReview, n.OnFailed.Policy);
        Assert.Equal("r_needs_review", n.OnFailed.RuleId);
        Assert.Equal(0.6, n.Scoring!.ReviewBelow);
        Assert.Equal("error", n.ValidatorOverrides!["FTL-NEWCON"]);
        Assert.Equal("ai_insight", n.Display!.InsightPath);
        Assert.Equal("Qualifier", n.Display.TabTitle);
    }

    [Fact]
    public void Display_show_with_next_is_read_and_defaults_to_own_tab()
    {
        const string withFlag = """{"blocks":[{"id":"p","type":"AGENT","settings":{"agentNode":{"agentSlug":"s","display":{"tabTitle":"Documents","showWithNext":true}}}}]}""";
        const string without = """{"blocks":[{"id":"p","type":"AGENT","settings":{"agentNode":{"agentSlug":"s","display":{"tabTitle":"Documents"}}}}]}""";
        Assert.True(WorkflowAgentNodeJson.TryRead(withFlag, "p", out var a));
        Assert.True(a.Display!.ShowWithNext);
        Assert.True(WorkflowAgentNodeJson.TryRead(without, "p", out var b));
        Assert.Null(b.Display!.ShowWithNext);
    }

    [Fact]
    public void Display_renderer_is_read_written_and_absent_by_default()
    {
        const string quote = """{"blocks":[{"id":"q","type":"AGENT","settings":{"agentNode":{"agentSlug":"s","display":{"tabTitle":"Quote","renderer":"quote-form"}}}}]}""";
        const string plain = """{"blocks":[{"id":"q","type":"AGENT","settings":{"agentNode":{"agentSlug":"s","display":{"tabTitle":"Quote"}}}}]}""";
        Assert.True(WorkflowAgentNodeJson.TryRead(quote, "q", out var a));
        Assert.Equal("quote-form", a.Display!.Renderer);
        Assert.Contains("\"renderer\":\"quote-form\"", WorkflowAgentNodeJson.Serialize(a));
        Assert.True(WorkflowAgentNodeJson.TryRead(plain, "q", out var b));
        Assert.Null(b.Display!.Renderer);
        Assert.DoesNotContain("renderer", WorkflowAgentNodeJson.Serialize(b));
    }

    [Theory]
    [InlineData("act_prep")]
    [InlineData("act_qualify")]
    public void Round_trip_keeps_every_value_of_the_fixture(string activityId)
    {
        var parsed = Node(activityId);
        var written = WorkflowAgentNodeJson.Serialize(parsed);

        // Serialize -> read again gives the same settings ...
        using var doc = JsonDocument.Parse(written);
        Assert.True(WorkflowAgentNodeJson.TryParse(doc.RootElement, out var again));
        Assert.Equal(written, WorkflowAgentNodeJson.Serialize(again));

        // ... and nothing of the stored node (null members aside) is lost or renamed.
        using var source = JsonDocument.Parse(RfqWorkflowJson());
        var block = source.RootElement.GetProperty("Blocks").EnumerateArray().First(b => b.GetProperty("Id").GetString() == activityId);
        var original = StripNulls(JsonNode.Parse(block.GetProperty("Settings").GetProperty("agentNode").GetRawText())!);
        Assert.True(JsonNode.DeepEquals(original, JsonNode.Parse(written)), $"expected {original.ToJsonString()}\nactual   {written}");
    }

    [Fact]
    public void The_standalone_node_fixture_equals_the_node_inside_the_workflow_excerpt()
    {
        using var doc = JsonDocument.Parse(ReadFixture("node-settings", "qualify.agent-node.json"));
        Assert.True(WorkflowAgentNodeJson.TryParse(doc.RootElement, out var standalone));
        Assert.Equal(WorkflowAgentNodeJson.Serialize(Node("act_qualify")), WorkflowAgentNodeJson.Serialize(standalone));
    }

    [Fact]
    public void Every_outcome_and_failure_rule_id_of_the_fixtures_is_a_rule_of_its_block()
    {
        var steps = RfqSteps();
        foreach (var id in new[] { "act_prep", "act_qualify" })
        {
            var ruleIds = WorkflowStepActionsHelper.ParseActions(steps.First(s => s.ActivityId == id).ActionsJson).Select(a => a.Id).ToHashSet();
            var node = Node(id);
            Assert.All(node.Outcomes.Values, r => Assert.Contains(r, ruleIds));
            Assert.Contains(node.OnFailed.RuleId!, ruleIds);
        }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("""{"Blocks":[{"Id":"a","Type":"AGENT","Settings":{}}]}""")]
    [InlineData("""{"Blocks":[{"Id":"a","Type":"AGENT","Settings":{"agentNode":"oops"}}]}""")]
    public void Missing_or_unreadable_settings_are_reported_not_thrown(string? json)
    {
        Assert.False(WorkflowAgentNodeJson.TryRead(json, "a", out _));
        Assert.Empty(WorkflowAgentNodeJson.ReadAll(json));
    }

    [Fact]
    public void Lower_case_designer_property_names_are_read_too()
    {
        const string json = """{"blocks":[{"id":"x","type":"AGENT","name":"My node","settings":{"agentNode":{"agentSlug":"s","outcomes":{"A":"r1"}}}}]}""";
        Assert.True(WorkflowAgentNodeJson.TryRead(json, "X", out var n));
        Assert.Equal("s", n.AgentSlug);
        Assert.Equal("r1", n.Outcomes["A"]);
        Assert.Equal("My node", WorkflowAgentNodeJson.ReadBlockName(json, "x"));
    }

    [Theory]
    [InlineData("AGENT", true)]
    [InlineData("agent", true)]
    [InlineData(" AGENT ", true)]
    [InlineData("QUALIFY_AGENT", false)]
    [InlineData("QUOTE_AGENT", false)]
    [InlineData("DOCUMENT_GENERATE_AGENT", false)]
    [InlineData("AP_AGENT", false)]
    [InlineData("INTERNAL_ACTOR", false)]
    [InlineData(null, false)]
    public void Detector_matches_only_the_generic_stage_type(string? stageType, bool expected)
    {
        var step = WorkflowStep.Create(Guid.NewGuid(), "Some step", StepType.Manual, 1, activityId: "a", stageType: stageType);
        Assert.Equal(expected, AgentStepDetector.IsAgentStep(step));
        Assert.Equal(expected, AgentStepDetector.IsAgentStageType(stageType));
    }

    [Fact]
    public void Legacy_detectors_do_not_see_a_plain_agent_step_and_the_agent_detector_does_not_see_legacy_steps()
    {
        var wf = WorkflowEntity.Create(Guid.NewGuid(), "w", null, TriggerType.Manual, Guid.NewGuid());
        var generic = WorkflowStep.Create(wf.Id, "Qualify", StepType.Automated, 1, activityId: "g", stageType: "AGENT");
        Assert.Null(FtlAgentStepDetector.HangfireMode(generic));
        Assert.False(WorkflowStepTransitionHelper.IsApAgentStep(generic));

        foreach (var (stage, mode) in new[] { ("QUALIFY_AGENT", FtlAgentStepDetector.Qualifier), ("QUOTE_AGENT", FtlAgentStepDetector.Quote), ("DOCUMENT_GENERATE_AGENT", FtlAgentStepDetector.Document) })
        {
            var legacy = WorkflowStep.Create(wf.Id, "Legacy", StepType.Manual, 2, activityId: "l", stageType: stage);
            Assert.Equal(mode, FtlAgentStepDetector.HangfireMode(legacy));
            Assert.False(AgentStepDetector.IsAgentStep(legacy));
        }
    }

    [Fact]
    public void Legacy_detectors_also_match_by_step_name_which_is_why_the_handlers_check_the_generic_type_first()
    {
        var wf = WorkflowEntity.Create(Guid.NewGuid(), "w", null, TriggerType.Manual, Guid.NewGuid());
        var generic = WorkflowStep.Create(wf.Id, "Qualify Agent", StepType.Automated, 1, activityId: "g", stageType: "AGENT");
        Assert.True(AgentStepDetector.IsAgentStep(generic));
        Assert.Equal(FtlAgentStepDetector.Qualifier, FtlAgentStepDetector.HangfireMode(generic)); // legacy name match: handlers skip it for AGENT steps
    }

    [Theory]
    [InlineData("AGENT", StepType.Automated)]
    [InlineData("agent", StepType.Automated)]
    [InlineData("AP_AGENT", StepType.Automated)]
    [InlineData("QUALIFY_AGENT", StepType.Manual)]
    [InlineData("INTERNAL_ACTOR", StepType.Approval)]
    public void Block_type_agent_maps_to_automated_and_nothing_else_changed(string blockType, StepType expected) =>
        Assert.Equal(expected, WorkflowStepSyncService.MapBlockTypeToStepType(blockType));

    private static JsonNode StripNulls(JsonNode node)
    {
        switch (node)
        {
            case JsonObject o:
                foreach (var key in o.Where(kv => kv.Value is null).Select(kv => kv.Key).ToList())
                    o.Remove(key);
                foreach (var kv in o.ToList())
                    StripNulls(kv.Value!);
                break;
            case JsonArray a:
                foreach (var item in a.Where(i => i != null))
                    StripNulls(item!);
                break;
        }

        return node;
    }
}
