using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class AgentRunHelpersTests
{
    // ---- retry rules

    [Theory]
    [InlineData("abandoned: the run was interrupted", true)]
    [InlineData("interrupted: agents restarted", true)]
    [InlineData("model_timeout: model call exceeded the 180s timeout", true)]
    [InlineData("model_error: 500", true)]
    [InlineData("service_unavailable: could not reach", true)]
    [InlineData("bad_input: nothing to read", false)]
    [InlineData("validation: failed", false)]
    [InlineData("disabled: Agent Builder is not enabled", false)]
    [InlineData(null, false)]
    public void Transient_failure_kinds(string? error, bool transient) => Assert.Equal(transient, AgentFailure.IsTransient(error));

    [Fact]
    public void Failure_kind_is_the_text_before_the_first_colon() =>
        Assert.Equal("model_timeout", AgentFailure.Kind("model_timeout: model call exceeded"));

    [Fact]
    public void A_transient_failure_gets_exactly_one_extra_attempt_whatever_the_policy()
    {
        var node = Node("act_qualify"); // route_to_review
        Assert.True(AgentFailure.ShouldRetry(node, attempt: 1, firstAttempt: 1, "abandoned: x"));
        Assert.False(AgentFailure.ShouldRetry(node, attempt: 2, firstAttempt: 1, "abandoned: x"));
        Assert.False(AgentFailure.ShouldRetry(node, attempt: 1, firstAttempt: 1, "bad_input: x"));
    }

    [Fact]
    public void Retry_policy_allows_max_attempts_in_total_for_any_failure_kind()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, MaxAttempts = 3, RuleId = "r_needs_review" } };
        Assert.True(AgentFailure.ShouldRetry(node, 1, 1, "validation: x"));
        Assert.True(AgentFailure.ShouldRetry(node, 2, 1, "validation: x"));
        Assert.False(AgentFailure.ShouldRetry(node, 3, 1, "validation: x"));
    }

    [Fact]
    public void Retry_policy_attempts_are_counted_from_the_first_attempt_of_this_job()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, MaxAttempts = 2 } };
        Assert.True(AgentFailure.ShouldRetry(node, 5, 5, "x: y"));
        Assert.False(AgentFailure.ShouldRetry(node, 6, 5, "x: y"));
    }

    [Fact]
    public void Retry_policy_is_capped()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, MaxAttempts = 999 } };
        Assert.True(AgentFailure.ShouldRetry(node, 4, 1, "x: y"));
        Assert.False(AgentFailure.ShouldRetry(node, 5, 1, "x: y"));
    }

    // ---- comment template

    [Fact]
    public void Comment_template_of_the_qualify_fixture_renders_outcome_confidence_and_summary()
    {
        var run = Envelope("ftl-qualify.qualify");
        var text = AgentCommentTemplate.Render(Node("act_qualify"), run);
        Assert.StartsWith("AI Agent: QUALIFY (0.92). This is a modernization of four existing elevators.", text);
    }

    [Fact]
    public void Unknown_placeholders_render_empty_and_output_paths_are_supported()
    {
        var settings = Node("act_qualify") with { Display = new AgentNodeDisplay { CommentTemplate = "[{{nope}}] {{output.project_name}} / {{output.matched_items[0].item}} / {{ agent }} v{{version}} {{status}}" } };
        var text = AgentCommentTemplate.Render(settings, Envelope("ftl-qualify.qualify"));
        Assert.Equal("[] Example Tower Elevator Modernization / Governor, left hand (4 units) / ftl-qualify v1 succeeded", text);
    }

    [Fact]
    public void Missing_template_uses_the_default()
    {
        var text = AgentCommentTemplate.Render(Node("act_qualify") with { Display = null }, Envelope("ftl-qualify.disqualify"));
        Assert.StartsWith("ftl-qualify: DISQUALIFY.", text);
    }

    [Fact]
    public void Review_runs_list_the_validator_errors()
    {
        var run = Envelope("ftl-qualify.review-after-repairs");
        var text = AgentCommentTemplate.WithReviewErrors("Needs review.", run);
        Assert.Contains("FTL-RULE-EXISTS", text);
        Assert.StartsWith("Needs review.\nNeeds review:", text);
    }

    // ---- output path

    [Fact]
    public void Output_path_reads_nested_and_indexed_values()
    {
        using var doc = JsonDocument.Parse("""{"a":{"b":[{"c":1.5},{"c":"x"}]},"n":null,"s":"t"}""");
        var root = doc.RootElement;
        Assert.True(AgentOutputPath.TryGetDouble(root, "a.b[0].c", out var d));
        Assert.Equal(1.5, d);
        Assert.Equal("x", AgentOutputPath.GetText(root, "output.a.b[1].c"));
        Assert.Null(AgentOutputPath.GetText(root, "n"));
        Assert.False(AgentOutputPath.TryGet(root, "a.b[5].c", out _));
        Assert.False(AgentOutputPath.TryGet(root, "x.y", out _));
        Assert.Equal("t", AgentOutputPath.GetText(root, "s"));
    }

    // ---- summary row

    [Fact]
    public void Summary_row_takes_node_paths_over_the_envelope_display()
    {
        var run = Envelope("ftl-qualify.qualify");
        var row = AgentSummaryRowBuilder.Build(Guid.NewGuid(), Guid.NewGuid(), "act_qualify", "Qualify", Node("act_qualify"), run, DateTimeOffset.UtcNow);
        Assert.Equal("ftl-qualify", row.AgentSlug);
        Assert.Equal("QUALIFY", row.Outcome);
        Assert.Equal(AgentRunStatuses.Succeeded, row.Status);
        Assert.Equal("Pursue: modernization of 4 cars, governors and roller guides requested.", row.Insight);
        Assert.Equal(0.92m, row.Score);
        Assert.Equal("Example Tower Elevator Modernization", row.Project);
        Assert.Equal("Example Builders Ltd", row.Party);
        Assert.Equal("Qualify", row.NodeName);
    }

    [Fact]
    public void Summary_row_of_a_failed_run_still_has_status_and_agent()
    {
        var row = AgentSummaryRowBuilder.Build(Guid.NewGuid(), Guid.NewGuid(), "act_qualify", null, Node("act_qualify"), Envelope("ftl-qualify.failed"), DateTimeOffset.UtcNow);
        Assert.Equal(AgentRunStatuses.Failed, row.Status);
        Assert.Null(row.Outcome);
        Assert.Null(row.Insight);
        Assert.Null(row.Score);
    }
}
