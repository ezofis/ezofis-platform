using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Contract 4.1/4.2/4.4: the shared fixtures in contracts/agent-builder deserialize into the contract records and keep their meaning
/// (the JSON Schemas themselves are validated by the agents pytest). No behaviour is tested here, only that the shapes agree.
/// </summary>
public sealed class AgentContractsTests
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = false, UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow };

    private static string Fixtures()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "contracts", "agent-builder", "fixtures")))
            dir = dir.Parent;
        Assert.NotNull(dir);
        return Path.Combine(dir!.FullName, "contracts", "agent-builder", "fixtures");
    }

    private static T Load<T>(params string[] parts) => JsonSerializer.Deserialize<T>(File.ReadAllText(Path.Combine(new[] { Fixtures() }.Concat(parts).ToArray())), Json)!;

    public static IEnumerable<object[]> EnvelopeFiles() =>
        Directory.GetFiles(Path.Combine(Fixtures(), "envelopes"), "*.json").OrderBy(f => f).Select(f => new object[] { Path.GetFileName(f) });

    [Theory]
    [MemberData(nameof(EnvelopeFiles))]
    public void Envelope_fixtures_deserialize_and_keep_their_status_rules(string file)
    {
        var e = Load<AgentRunEnvelope>("envelopes", file);
        Assert.False(string.IsNullOrEmpty(e.RunId));
        Assert.Contains(e.Status, new[] { AgentRunStatuses.Running, AgentRunStatuses.Succeeded, AgentRunStatuses.Review, AgentRunStatuses.Failed });
        if (e.Status == AgentRunStatuses.Succeeded) { Assert.NotNull(e.Output); Assert.Null(e.Error); }
        else Assert.Null(e.Output);
        if (e.Status == AgentRunStatuses.Failed) Assert.False(string.IsNullOrEmpty(e.Error));
        Assert.Equal(AgentRunStatuses.IsFinished(e.Status), e.Status != AgentRunStatuses.Running);
    }

    [Fact]
    public void Review_envelope_has_errors_and_a_rejected_output_but_no_accepted_output()
    {
        var e = Load<AgentRunEnvelope>("envelopes", "ftl-qualify.review-after-repairs.json");
        Assert.Equal(AgentRunStatuses.Review, e.Status);
        Assert.Equal("NEEDS_REVIEW", e.Outcome);
        Assert.NotNull(e.Review);
        Assert.Equal("FTL-RULE-EXISTS", e.Review!.Errors[0].Id);
        Assert.NotNull(e.Review.RejectedOutput);
        Assert.Null(e.Output);
    }

    [Fact]
    public void Qualify_envelope_carries_display_values_for_the_projection()
    {
        var e = Load<AgentRunEnvelope>("envelopes", "ftl-qualify.qualify.json");
        Assert.Equal("QUALIFY", e.Outcome);
        Assert.Equal("Qualifier", e.Display.TabTitle);
        Assert.Equal(0.92, e.Display.Score);
        Assert.Equal("Example Tower Elevator Modernization", e.Display.Project);
        Assert.Equal("success", e.Display.Chip!.Tone);
        Assert.True(e.Display.Insight!.Length <= 120);
    }

    [Theory]
    [InlineData("prep.agent-node.json", "document-preparation")]
    [InlineData("qualify.agent-node.json", "ftl-qualify")]
    public void Node_settings_fixtures_deserialize(string file, string slug)
    {
        var s = Load<AgentNodeSettings>("node-settings", file);
        Assert.Equal(slug, s.AgentSlug);
        Assert.NotEmpty(s.Outcomes);
        Assert.Equal(AgentFailurePolicies.RouteToReview, s.OnFailed.Policy);
        Assert.False(string.IsNullOrEmpty(s.OnFailed.RuleId));
    }

    [Fact]
    public void Document_preparation_needs_ocr_routes_to_the_review_rule()
    {
        var s = Load<AgentNodeSettings>("node-settings", "prep.agent-node.json");
        var e = Load<AgentRunEnvelope>("envelopes", "document-preparation.needs_ocr.json");
        Assert.Equal(s.OnFailed.RuleId, s.Outcomes[e.Outcome!]);
    }

    [Fact]
    public void Qualify_node_mapping_has_tables_with_columns_and_a_pinned_version()
    {
        var s = Load<AgentNodeSettings>("node-settings", "qualify.agent-node.json");
        Assert.Equal(AgentVersionPolicies.Pinned, s.VersionPolicy);
        Assert.Equal(1, s.PinnedVersion);
        var tables = s.Form!.Mapping.Where(m => m.Kind == "table").ToList();
        Assert.Equal(2, tables.Count);
        Assert.All(tables, t => Assert.NotEmpty(t.Columns!));
        Assert.Contains("ctl_company", s.Form.ProtectedFields!);
        Assert.Equal("act_prep", s.Inputs!.Steps!["prep"]);
        Assert.Equal(JsonValueKind.String, s.Inputs.Attachments!.Value.ValueKind);
    }

    [Fact]
    public void Workflow_excerpt_agent_blocks_resolve_their_rule_ids()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures(), "node-settings", "rfq-generic.workflow-excerpt.json")));
        var rules = doc.RootElement.GetProperty("Rules").EnumerateArray()
            .ToDictionary(r => r.GetProperty("Id").GetString()!, r => r.GetProperty("FromBlockId").GetString()!);
        foreach (var block in doc.RootElement.GetProperty("Blocks").EnumerateArray().Where(b => b.GetProperty("Type").GetString() == "AGENT"))
        {
            var id = block.GetProperty("Id").GetString()!;
            var node = JsonSerializer.Deserialize<AgentNodeSettings>(block.GetProperty("Settings").GetProperty("agentNode").GetRawText(), Json)!;
            foreach (var ruleId in node.Outcomes.Values.Append(node.OnFailed.RuleId!))
                Assert.Equal(id, rules[ruleId]);
        }
    }

    [Fact]
    public void Permissions_helper_grants_staff_everything_and_others_only_their_actions()
    {
        var user = new AgentPermissions(false, new HashSet<string> { AgentActions.View });
        Assert.True(user.Has(AgentActions.View));
        Assert.False(user.Has(AgentActions.Manage));
        Assert.True(new AgentPermissions(true, new HashSet<string>()).Has(AgentActions.Manage));
        Assert.Equal(7, AgentActions.All.Count);
    }
}
