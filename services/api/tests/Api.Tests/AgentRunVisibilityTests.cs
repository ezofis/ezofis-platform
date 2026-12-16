using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>P4-7 (e): model, tokens, cost, run id and the raw trace never reach a caller who is not a Tenant Admin or EZOFIS staff. Synthetic data only.</summary>
public sealed class AgentRunVisibilityTests
{
    private const string RunId = "00000000-0000-4000-8000-0000000000aa";
    private const string Model = "azure/model-ref-for-test-only";

    // Strings that must be absent for a normal user and present for an admin.
    private static readonly string[] Internals = { RunId, Model, "tokens_in", "tokens_out", "cached_tokens_in", "model_ref", "model_params", "run_id", "usage", "correlation_id", "RAWPROMPT" };

    private static string RecordJson(string? error = null) => JsonSerializer.Serialize(new
    {
        run = new
        {
            run_id = RunId, agent = "demo-agent", agent_version = 3, status = error == null ? "succeeded" : "failed", outcome = "OK",
            output = new { decision = "ok" }, summary = "All good", insight = "Fine", warnings = Array.Empty<object>(),
            usage = new { tokens_in = 1200, tokens_out = 80, latency_ms = 5000, tool_calls = 3, cached_tokens_in = 10, tokens_raw = 1280, tokens_weighted = 1000 },
            correlation_id = "corr-1", model_ref = Model, model_params = new { temperature = 0 }, error,
            review = (object?)null, display = new { tab_title = "Demo", chip = (object?)null },
        },
        record = new
        {
            status = "succeeded", outcome = "OK", started_at = "2026-01-01T00:00:00Z", finished_at = "2026-01-01T00:00:05Z", attempt = 1,
            model_ref = Model, tokens_in = 1200, tokens_out = 80, latency_ms = 5000, cached_tokens_in = 10, correlation_id = "corr-1",
            agent_version_id = "ver-1", workflow_id = "wf", resource_revisions = new { },
        },
        trace = new
        {
            detail = "summary",
            steps = new object[]
            {
                new { seq = 1, kind = "model_call", ms = 900, tokens_in = 700, tokens_out = 40, at = "2026-01-01T00:00:01Z", model = Model, sentence = "Thought about the next step", request = "RAWPROMPT" },
                new { seq = 2, kind = "tool_call", ms = 5, tokens_in = 0, tokens_out = 0, at = "2026-01-01T00:00:02Z", name = "get_rule", arguments = new { rule_key = "RAWPROMPT" }, sentence = "Looked up rule R-1" },
            },
            model_calls = new object[] { new { seq = 1, model = Model } },
            tool_calls = new object[] { new { seq = 2, name = "get_rule" } },
            validator_results = Array.Empty<object>(), repairs = Array.Empty<object>(),
            narrative = new object[] { new { seq = 2, kind = "tool_call", text = "Looked up rule R-1", tone = "neutral" } },
        },
    });

    private static async Task<string> GetRunBody(FakeAuthorizer who, string? error = null)
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, RecordJson(error)) };
        var result = await Controller(client, who).GetRun(Guid.NewGuid().ToString(), "summary", default);
        return result switch
        {
            ContentResult c => c.Content!,
            ObjectResult o => JsonSerializer.Serialize(o.Value),
            _ => throw new Xunit.Sdk.XunitException("unexpected result " + result),
        };
    }

    [Fact]
    public async Task ATenantUser_GetsNoModelTokensCostRunIdOrRawTrace_ButKeepsTheSentences()
    {
        var body = await GetRunBody(new FakeAuthorizer(false, "view"));
        foreach (var secret in Internals)
            Assert.DoesNotContain(secret, body);
        Assert.DoesNotContain("cost", body, StringComparison.OrdinalIgnoreCase);
        using var doc = JsonDocument.Parse(body);
        Assert.True(doc.RootElement.GetProperty("restricted").GetBoolean());
        Assert.Equal("All good", doc.RootElement.GetProperty("run").GetProperty("summary").GetString());
        Assert.Equal("Looked up rule R-1", doc.RootElement.GetProperty("trace").GetProperty("narrative")[0].GetProperty("text").GetString());
        Assert.Equal("Looked up rule R-1", doc.RootElement.GetProperty("trace").GetProperty("steps")[1].GetProperty("sentence").GetString());
        Assert.False(doc.RootElement.GetProperty("trace").GetProperty("steps")[1].TryGetProperty("arguments", out _));
    }

    [Theory]
    [InlineData("tenant-admin")]
    [InlineData("staff")]
    public async Task AnAdmin_StillSeesEverything(string who)
    {
        var auth = who == "staff" ? new FakeAuthorizer(true) : FakeAuthorizer.AsAdmin("view");
        var body = await GetRunBody(auth);
        foreach (var field in Internals.Where(x => x != "RAWPROMPT" && x != "usage"))
            Assert.Contains(field, body);
        Assert.Contains("\"usage\"", body);
        Assert.Contains("narrative", body);
    }

    [Fact]
    public async Task AUserWithEveryActionButNoAdminRoleGetsTheRestrictedView()
    {
        // Holding every Agent Builder action does not make a caller an admin: only the Tenant Admin role or staff does.
        var body = await GetRunBody(new FakeAuthorizer(false, "view", "create", "edit", "delete", "approve", "export", "manage"));
        Assert.DoesNotContain(Model, body);
    }

    [Fact]
    public async Task AnAnswerThatCannotBeFiltered_IsNotPassedOn()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "not json") };
        var result = await Controller(client, new FakeAuthorizer(false, "view")).GetRun(Guid.NewGuid().ToString(), "summary", default);
        Assert.Equal(503, StatusOf(result));
    }

    [Fact]
    public async Task AModelErrorMessage_IsReplacedForATenantUser_ButOtherFailureKindsReadAsTheyAre()
    {
        var body = await GetRunBody(new FakeAuthorizer(false, "view"), $"model_error: deployment {Model} is gone");
        Assert.DoesNotContain(Model, body);
        Assert.Contains("model_error: The agent could not finish this run.", body);
        var round = await GetRunBody(new FakeAuthorizer(false, "view"), "round_limit: model call limit reached");
        Assert.Contains("round_limit: model call limit reached", round);
    }

    private static AgentRunEnvelope Envelope() => new()
    {
        RunId = RunId, Agent = "demo-agent", AgentVersion = 3, Status = "succeeded", Outcome = "OK", Summary = "All good",
        Usage = new AgentRunUsage { TokensIn = 1200, TokensOut = 80, LatencyMs = 5000, ToolCalls = 3 },
        CorrelationId = "corr-1", ModelRef = Model,
    };

    [Fact]
    public void TheTicketRunsList_ForATenantUser_HasNoInternals()
    {
        var runs = new[] { new AgentInstanceRun("act-1", "Node", 1, DateTimeOffset.UnixEpoch, Envelope(), "ver-1") };
        var json = AgentRunVisibility.InstanceRunsForViewer(new { runs }).ToJsonString();
        foreach (var secret in new[] { RunId, Model, "tokens_in", "tokens_out", "usage", "model_ref", "run_id", "correlation_id", "corr-1" })
            Assert.DoesNotContain(secret, json);
        Assert.Contains("\"activityId\":\"act-1\"", json);
        Assert.Contains("All good", json);
        Assert.Contains("\"agent_version\":3", json);
    }

    [Fact]
    public void TheTicketRunsList_ForAnAdmin_IsTheUnchangedObject()
    {
        // The admin path serialises the typed list itself, so every existing field stays.
        var json = JsonSerializer.Serialize(new { runs = new[] { new AgentInstanceRun("act-1", "Node", 1, DateTimeOffset.UnixEpoch, Envelope(), "ver-1") } },
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains(RunId, json);
        Assert.Contains("tokens_in", json);
        Assert.Contains("model_ref", json);
    }

    [Fact]
    public void LiveAndRerun_ForATenantUser_DropTheRunId()
    {
        var live = AgentRunVisibility.LiveForViewer(new { live = new AgentLiveRun(RunId, "running", null, new[] { new AgentLiveStep("tool_call", "Reading doc", 10, null) }) }).ToJsonString();
        Assert.DoesNotContain(RunId, live);
        Assert.Contains("Reading doc", live);
        var rerun = AgentRunVisibility.RerunForViewer(new AgentRerunResult(RunId, 2, "succeeded", "OK", false,
            new AgentRerunMapping(new[] { "total" }, Array.Empty<string>(), Array.Empty<AgentMapWarning>()), Envelope())).ToJsonString();
        foreach (var secret in new[] { RunId, Model, "tokens_in", "run_id", "runId" })
            Assert.DoesNotContain(secret, rerun);
        Assert.Contains("\"attempt\":2", rerun);
        Assert.Contains("total", rerun);
    }

    [Fact]
    public void OnlyAdminAndStaffCanSeeRunInternals()
    {
        var none = new HashSet<string>();
        Assert.False(new AgentPermissions(false, new HashSet<string> { "view", "manage" }).CanSeeRunInternals);
        Assert.True(new AgentPermissions(false, none, IsAdmin: true).CanSeeRunInternals);
        Assert.True(new AgentPermissions(true, none).CanSeeRunInternals);
    }

    [Theory]
    [InlineData("TenantAdmin", true)]
    [InlineData("Tenant Admin", true)]
    [InlineData("Admin", true)]
    [InlineData("TenantUser", false)]
    [InlineData("ExternalUser", false)]
    public void TheAdminRoleIsReadFromTheTokensRoleClaim(string role, bool expected)
    {
        var user = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("role", role) }, "test"));
        Assert.Equal(expected, AgentBuilderAuthorizer.IsAdmin(user));
    }
}
