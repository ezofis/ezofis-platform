using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Agents module A1a: the evaluation routes pass through to the agents service with the right permission, and the technical side ("admin") is removed for everyone but a Tenant Admin or staff.</summary>
public class AgentBuilderEvaluationTests
{
    private static readonly string SetId = Guid.NewGuid().ToString("D");
    private static readonly string CaseId = Guid.NewGuid().ToString("D");
    private static readonly string EvalId = Guid.NewGuid().ToString("D");

    private static JsonElement Obj(string json = "{}") => JsonDocument.Parse(json).RootElement;

    private static string Body(IActionResult result) => result switch
    {
        ContentResult c => c.Content ?? string.Empty,
        ObjectResult o => JsonSerializer.Serialize(o.Value),
        _ => string.Empty,
    };

    private const string WithAdmin = "{\"cases\":6,\"time_text\":\"about a minute\",\"admin\":{\"tokens_total\":{\"low\":1}},\"evaluation\":{\"id\":\"e1\",\"admin\":{\"tokens_used\":5},\"cases\":[{\"name\":\"a\",\"admin\":{\"x\":1}}]}}";

    private static readonly (string Name, string[] Needs, Func<AgentBuilderController, Task<IActionResult>> Call, HttpMethod Method, string Path)[] Routes =
    {
        ("set create", new[] { "edit" }, c => c.CreateTestSet("ftl-qualify", Obj("{\"name\":\"s\"}"), default), HttpMethod.Post, "agents/ftl-qualify/test-sets"),
        ("set update", new[] { "edit" }, c => c.UpdateTestSet(SetId, Obj(), default), HttpMethod.Patch, $"test-sets/{SetId}"),
        ("set delete", new[] { "edit" }, c => c.DeleteTestSet(SetId, default), HttpMethod.Delete, $"test-sets/{SetId}"),
        ("set cases", new[] { "edit" }, c => c.TestSetCases(SetId, default), HttpMethod.Get, $"test-sets/{SetId}/cases"),
        ("case add", new[] { "edit" }, c => c.AddTestSetCase(SetId, Obj(), default), HttpMethod.Post, $"test-sets/{SetId}/cases"),
        ("import", new[] { "edit" }, c => c.ImportTestSetCases(SetId, Obj(), default), HttpMethod.Post, $"test-sets/{SetId}/import"),
        ("case get", new[] { "edit" }, c => c.GetTestCase(CaseId, default), HttpMethod.Get, $"test-cases/{CaseId}"),
        ("case update", new[] { "edit" }, c => c.UpdateTestCase(CaseId, Obj(), default), HttpMethod.Patch, $"test-cases/{CaseId}"),
        ("case delete", new[] { "edit" }, c => c.DeleteTestCase(CaseId, default), HttpMethod.Delete, $"test-cases/{CaseId}"),
        ("estimate", new[] { "edit" }, c => c.EstimateEvaluation("ftl-qualify", Obj(), default), HttpMethod.Post, "agents/ftl-qualify/evaluations/estimate"),
        ("start", new[] { "edit" }, c => c.StartEvaluation("ftl-qualify", Obj(), default), HttpMethod.Post, "agents/ftl-qualify/evaluations"),
        ("list", new[] { "view" }, c => c.ListEvaluations("ftl-qualify", null, default), HttpMethod.Get, "agents/ftl-qualify/evaluations?limit=10"),
        ("get", new[] { "edit" }, c => c.GetEvaluation("ftl-qualify", EvalId, default), HttpMethod.Get, $"agents/ftl-qualify/evaluations/{EvalId}"),
        ("cancel", new[] { "edit" }, c => c.CancelEvaluation("ftl-qualify", EvalId, default), HttpMethod.Post, $"agents/ftl-qualify/evaluations/{EvalId}/cancel"),
        ("why", new[] { "edit" }, c => c.EvaluationCase("ftl-qualify", EvalId, CaseId, default), HttpMethod.Get, $"agents/ftl-qualify/evaluations/{EvalId}/cases/{CaseId}"),
        ("try start", new[] { "create" }, c => c.TryStart("ftl-qualify", Obj("{\"message\":\"hi\"}"), default), HttpMethod.Post, "agents/ftl-qualify/draft/try"),
        ("try turn", new[] { "create" }, c => c.TryTurn("ftl-qualify", EvalId, Obj("{\"message\":\"hi\"}"), default), HttpMethod.Post, $"agents/ftl-qualify/draft/try/{EvalId}/turns"),
        ("try read", new[] { "create" }, c => c.TryRead("ftl-qualify", EvalId, default), HttpMethod.Get, $"agents/ftl-qualify/draft/try/{EvalId}"),
        ("try end", new[] { "create" }, c => c.TryEnd("ftl-qualify", EvalId, default), HttpMethod.Delete, $"agents/ftl-qualify/draft/try/{EvalId}"),
        ("try save case", new[] { "edit" }, c => c.TrySaveCase("ftl-qualify", EvalId, Obj("{\"name\":\"n\"}"), default), HttpMethod.Post, $"agents/ftl-qualify/draft/try/{EvalId}/save-case"),
        ("readiness", new[] { "view" }, c => c.PublishReadiness("ftl-qualify", default), HttpMethod.Get, "agents/ftl-qualify/publish-readiness"),
    };

    [Fact]
    public async Task EveryRoute_CallsTheAgentsServiceWithTheRightMethodAndPath_WhenThePermissionIsThere()
    {
        foreach (var (name, needs, call, method, path) in Routes)
        {
            var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{}") };
            var result = await call(Controller(client, new FakeAuthorizer(false, needs)));
            Assert.True(StatusOf(result) == 200, name);
            var sent = Assert.Single(client.Calls);
            Assert.True(sent.Method == method, name);
            Assert.True(sent.Path == path || sent.Path == path + "?include_holdout=true", $"{name}: {sent.Path}");
        }
    }

    [Fact]
    public async Task EveryRoute_IsRefused_WithoutItsAction_AndNothingIsSent()
    {
        foreach (var (name, needs, call, _, _) in Routes)
        {
            var others = AllActions.Where(a => !needs.Contains(a)).ToArray();
            var client = new RecordingClient();
            var result = await call(Controller(client, new FakeAuthorizer(false, others)));
            Assert.True(StatusOf(result) == 403, name);
            Assert.True(client.Calls.Count == 0, name);
        }
    }

    private static readonly string[] AllActions = { "view", "create", "edit", "delete", "approve", "export", "manage" };

    [Fact]
    public async Task ViewOnly_CanReadReadinessAndTheList_ButNotCasesOrResults()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{}") };
        var viewer = new FakeAuthorizer(false, "view");
        Assert.Equal(200, StatusOf(await Controller(client, viewer).PublishReadiness("ftl-qualify", default)));
        Assert.Equal(200, StatusOf(await Controller(client, viewer).ListEvaluations("ftl-qualify", 5, default)));
        Assert.Equal(403, StatusOf(await Controller(client, viewer).GetEvaluation("ftl-qualify", EvalId, default)));
        Assert.Equal(403, StatusOf(await Controller(client, viewer).TestSetCases(SetId, default)));
        Assert.Equal("agents/ftl-qualify/evaluations?limit=5", client.Calls[1].Path);
    }

    [Fact]
    public async Task TheTechnicalSide_IsRemovedForAnEditor_AndKeptForATenantAdminAndStaff()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, WithAdmin) };

        var editor = Body(await Controller(client, new FakeAuthorizer(false, "view", "edit")).EstimateEvaluation("ftl-qualify", Obj(), default));
        Assert.DoesNotContain("admin", editor);
        Assert.DoesNotContain("tokens", editor);
        Assert.Contains("about a minute", editor);
        Assert.Contains("\"name\":\"a\"", editor);

        var tenantAdmin = Body(await Controller(client, FakeAuthorizer.AsTenantAdmin("view", "edit", "manage")).EstimateEvaluation("ftl-qualify", Obj(), default));
        Assert.Contains("\"admin\":{\"tokens_total\"", tenantAdmin);
        Assert.Contains("\"tokens_used\":5", tenantAdmin);

        var staff = Body(await Controller(client, new FakeAuthorizer(true)).GetEvaluation("ftl-qualify", EvalId, default));
        Assert.Contains("\"tokens_used\":5", staff);

        // the same for the single case "why" and every other read
        var why = Body(await Controller(new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"summary\":\"s\",\"admin\":{\"run_id\":\"r\"}}") },
            new FakeAuthorizer(false, "view", "edit")).EvaluationCase("ftl-qualify", EvalId, CaseId, default));
        Assert.Equal("{\"summary\":\"s\"}", why);
    }

    [Fact]
    public async Task HoldoutCases_AreOnlyRequestedForATenantAdminOrStaff()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"cases\":[]}") };
        await Controller(client, new FakeAuthorizer(false, "view", "edit")).TestSetCases(SetId, default);
        await Controller(client, FakeAuthorizer.AsTenantAdmin("view", "edit", "manage")).TestSetCases(SetId, default);
        await Controller(client, new FakeAuthorizer(true)).TestSetCases(SetId, default);
        Assert.Equal($"test-sets/{SetId}/cases", client.Calls[0].Path);
        Assert.Equal($"test-sets/{SetId}/cases?include_holdout=true", client.Calls[1].Path);
        Assert.Equal($"test-sets/{SetId}/cases?include_holdout=true", client.Calls[2].Path);
    }

    [Fact]
    public async Task TheCaseFilter_IsPassedOnUnchanged_ToEstimateAndStart()
    {
        var client = new RecordingClient();
        var c = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        var body = $"{{\"cases\":[\"{CaseId}\"],\"repeats\":1}}";
        await c.EstimateEvaluation("ftl-qualify", Obj(body), default);
        await c.StartEvaluation("ftl-qualify", Obj(body), default);
        Assert.Equal(2, client.Calls.Count);
        Assert.All(client.Calls, call => Assert.Equal(new[] { CaseId }, JsonDocument.Parse(call.Body!).RootElement.GetProperty("cases").EnumerateArray().Select(e => e.GetString()).ToArray()));
    }

    [Fact]
    public async Task RefusalsFromTheAgents_ArePassedOnUnchanged_AndBadInputNeverLeavesTheApi()
    {
        var body = "{\"detail\":{\"error\":\"evaluation_running\",\"detail\":\"An evaluation of this agent is already running.\"}}";
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(409, body, null) };
        var c = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        var conflict = await c.StartEvaluation("ftl-qualify", Obj(), default);
        Assert.Equal(409, StatusOf(conflict));
        Assert.Contains("evaluation_running", Body(conflict));

        var none = new RecordingClient();
        var d = Controller(none, new FakeAuthorizer(false, "view", "edit"));
        Assert.Equal(404, StatusOf(await d.GetEvaluation("../etc", EvalId, default)));
        Assert.Equal(404, StatusOf(await d.GetEvaluation("ftl-qualify", "not-a-guid", default)));
        Assert.Equal(404, StatusOf(await d.EvaluationCase("ftl-qualify", EvalId, "x", default)));
        Assert.Equal(404, StatusOf(await d.GetTestCase("1", default)));
        Assert.Equal(400, StatusOf(await d.CreateTestSet("ftl-qualify", Obj("[]"), default)));
        Assert.Equal(400, StatusOf(await d.StartEvaluation("ftl-qualify", Obj("\"x\""), default)));
        Assert.Empty(none.Calls);
    }

    [Fact]
    public async Task Try_OnlyAcceptsFilesThisApiIssued_AndHidesCostFromAnEditor()
    {
        var none = new RecordingClient();
        var c = Controller(none, new FakeAuthorizer(false, "view", "create"));
        Assert.Equal(400, StatusOf(await c.TryStart("ftl-qualify", Obj("{\"files\":[{\"name\":\"a\",\"blob_path\":\"../secret\"}]}"), default)));
        Assert.Equal(400, StatusOf(await c.TryStart("ftl-qualify", Obj("{\"files\":\"x\"}"), default)));
        Assert.Equal(400, StatusOf(await c.TryStart("ftl-qualify", Obj("[]"), default)));
        Assert.Equal(404, StatusOf(await c.TryTurn("ftl-qualify", "nope", Obj(), default)));
        Assert.Empty(none.Calls);

        var answer = "{\"try\":{\"status\":\"done\",\"summary\":\"s\",\"admin\":{\"run_id\":\"r\",\"tokens_in\":5}}}";
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, answer) };
        var plain = Body(await Controller(client, new FakeAuthorizer(false, "view", "create")).TryStart("ftl-qualify", Obj("{\"message\":\"hi\"}"), default));
        Assert.DoesNotContain("admin", plain);
        Assert.DoesNotContain("tokens", plain);
        var admin = Body(await Controller(client, FakeAuthorizer.AsTenantAdmin("view", "create")).TryStart("ftl-qualify", Obj("{\"message\":\"hi\"}"), default));
        Assert.Contains("\"tokens_in\":5", admin);
    }

    [Fact]
    public async Task TheFeatureFlagAndTenantMismatch_StopEvaluationRoutesToo()
    {
        var client = new RecordingClient();
        var off = Controller(client, new FakeAuthorizer(true), Opts(enabled: false));
        Assert.Equal(404, StatusOf(await off.PublishReadiness("ftl-qualify", default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public void RemoveAdminBlocks_WorksAtAnyDepth()
    {
        var node = System.Text.Json.Nodes.JsonNode.Parse("{\"a\":{\"admin\":1,\"b\":[{\"admin\":2,\"c\":3}]},\"admin\":4}");
        AgentBuilderController.RemoveAdminBlocks(node);
        Assert.Equal("{\"a\":{\"b\":[{\"c\":3}]}}", node!.ToJsonString());
    }
}
