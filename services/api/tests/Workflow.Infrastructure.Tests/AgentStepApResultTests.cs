using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using MsOptions = Microsoft.Extensions.Options.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Node setting <c>apResult</c>: a generic agent node can save its answer as the ticket's AP result row (the row the AP screens read).
/// Off (absent or disabled) = no row and nothing else changes; on = one row with the selected part of the output; never blocks the move.
/// </summary>
public sealed class AgentStepApResultTests
{
    private static readonly Guid User = Guid.NewGuid(), Wf = Guid.NewGuid(), Inst = Guid.NewGuid();
    private const string Activity = "act_qualify";

    private sealed class FakeApResult : IAgentApResultWriter
    {
        public List<AgentApResultRow> Rows { get; } = new();
        public bool Throw { get; set; }

        public Task SaveAsync(AgentApResultRow row, CancellationToken cancellationToken = default)
        {
            if (Throw)
                throw new InvalidOperationException("table missing");
            Rows.Add(row);
            return Task.CompletedTask;
        }
    }

    private static (FakeEnv Env, FakeApResult Ap, AgentStepService Service) Build(AgentNodeApResult? apResult, AgentRunEnvelope envelope)
    {
        var env = new FakeEnv { Context = Context(Activity, Node(Activity) with { ApResult = apResult }) };
        var ap = new FakeApResult();
        var runs = new FakeRuns(new[] { envelope });
        var summary = new FakeSummary();
        // the Qualify node of the sample workflow reads the ticket's stored Document Preparation run (as in AgentStepServiceTests)
        var prepRun = runs.Seed(Envelope("document-preparation.prepared"));
        summary.Rows[(Inst, "act_prep")] = new AgentTicketSummaryRow(Inst, "act_prep", Wf, "Prep", "document-preparation", 1, Guid.Parse(prepRun),
            "succeeded", "READY", null, null, null, null, null, null, null, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(-5));
        var service = new AgentStepService(
            env, runs, StubProxy<IApAgentJobProgressService>.Create().Instance,
            MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1 }), NullLogger<AgentStepService>.Instance,
            new FakeMapper(), summary, summary, apResult: ap);
        return (env, ap, service);
    }

    private static AgentJobArgs Args() => new(Guid.NewGuid(), User, Wf, Inst, Activity, "form-1", null, 1);

    private static AgentRunEnvelope WithOutput(string json) =>
        Envelope("ftl-qualify.qualify") with { Output = JsonDocument.Parse(json).RootElement.Clone() };

    [Fact]
    public async Task Without_the_setting_no_row_is_saved_and_the_ticket_moves_as_before()
    {
        var (env, ap, service) = Build(null, Envelope("ftl-qualify.qualify"));
        await service.ExecuteAsync(Args(), "job-1");
        Assert.Empty(ap.Rows);
        Assert.Equal("Qualify", Assert.Single(env.Moves).Review);
    }

    [Fact]
    public async Task A_disabled_setting_saves_no_row()
    {
        var (env, ap, service) = Build(new AgentNodeApResult { Enabled = false, Path = "ap_result" }, WithOutput("""{"decision":"QUALIFY","ap_result":{"decision":"Matched"}}"""));
        await service.ExecuteAsync(Args(), "job-2");
        Assert.Empty(ap.Rows);
        Assert.Single(env.Moves);
    }

    [Fact]
    public async Task Enabled_saves_the_object_at_the_path_as_the_AP_result_row()
    {
        var (env, ap, service) = Build(
            new AgentNodeApResult { Enabled = true, Path = "ap_result" },
            WithOutput("""{"decision":"QUALIFY","ap_result":{"decision":"Matched","scores":{"total":96}}}"""));
        await service.ExecuteAsync(Args(), "job-3");

        var row = Assert.Single(ap.Rows);
        Assert.Equal(Wf, row.WorkflowId);
        Assert.Equal(Inst, row.InstanceId);
        Assert.Equal(User, row.UserId);
        Assert.Equal(Activity, row.Step.ActivityId);
        Assert.Equal("form-1", row.FormId);
        using var saved = JsonDocument.Parse(row.ResponseJson);
        Assert.Equal("Matched", saved.RootElement.GetProperty("decision").GetString());
        Assert.Equal(96, saved.RootElement.GetProperty("scores").GetProperty("total").GetInt32());
        Assert.Single(env.Moves); // the route is the agent's, unchanged
    }

    [Fact]
    public async Task An_empty_path_saves_the_whole_output()
    {
        var (_, ap, service) = Build(new AgentNodeApResult { Enabled = true }, WithOutput("""{"decision":"QUALIFY","po_number":"PO-1"}"""));
        await service.ExecuteAsync(Args(), "job-4");
        using var saved = JsonDocument.Parse(Assert.Single(ap.Rows).ResponseJson);
        Assert.Equal("PO-1", saved.RootElement.GetProperty("po_number").GetString());
    }

    [Fact]
    public async Task A_missing_path_saves_nothing_but_the_ticket_still_moves()
    {
        var (env, ap, service) = Build(new AgentNodeApResult { Enabled = true, Path = "ap_result" }, WithOutput("""{"decision":"QUALIFY"}"""));
        await service.ExecuteAsync(Args(), "job-5");
        Assert.Empty(ap.Rows);
        Assert.Single(env.Moves);
    }

    [Fact]
    public async Task A_failed_write_never_stops_the_ticket()
    {
        var (env, ap, service) = Build(new AgentNodeApResult { Enabled = true }, Envelope("ftl-qualify.qualify"));
        ap.Throw = true;
        await service.ExecuteAsync(Args(), "job-6");
        Assert.Equal("Qualify", Assert.Single(env.Moves).Review);
    }

    [Fact]
    public async Task A_review_run_has_no_accepted_answer_and_saves_no_row()
    {
        var (env, ap, service) = Build(new AgentNodeApResult { Enabled = true }, Envelope("ftl-qualify.review-after-repairs"));
        await service.ExecuteAsync(Args(), "job-7");
        Assert.Empty(ap.Rows);
        Assert.Single(env.Moves);
    }

    [Theory]
    [InlineData(null, "{\"a\":{\"b\":1}}")]
    [InlineData("a", "{\"b\":1}")]
    [InlineData(" a . b ", "1")]
    public void SelectPath_follows_dotted_paths(string? path, string expected)
    {
        using var doc = JsonDocument.Parse("""{"a":{"b":1}}""");
        Assert.Equal(expected, AgentStepService.SelectPath(doc.RootElement, path)!.Value.GetRawText());
    }

    [Fact]
    public void SelectPath_returns_null_for_a_missing_part()
    {
        using var doc = JsonDocument.Parse("""{"a":{"b":1}}""");
        Assert.Null(AgentStepService.SelectPath(doc.RootElement, "a.c"));
        Assert.Null(AgentStepService.SelectPath(doc.RootElement, "a.b.c"));
    }
}
