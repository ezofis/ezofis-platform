using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Package P2-D: flag, allow-list, status, the route x action enforcement matrix and the header-forgery rules.</summary>
public class AgentBuilderControllerTests
{
    private static readonly string[] AllActions = { "view", "create", "edit", "delete", "approve", "export", "manage" };

    // ---------------------------------------------------------------- the endpoints under test, each with the actions it needs (contract 4.3)

    private static readonly (string Name, string[] Needs, Func<AgentBuilderController, Task<IActionResult>> Call)[] Endpoints =
    {
        ("agents list", new[] { "view" }, c => c.ListAgents(null, default)),
        ("versions", new[] { "view" }, c => c.Versions("ftl-qualify", default)),
        ("version summary", new[] { "view" }, c => c.VersionSummary(Guid.NewGuid().ToString(), default)),
        ("run summary", new[] { "view" }, c => c.GetRun(Guid.NewGuid().ToString(), "summary", default)),
        ("run full", new[] { "view", "manage" }, c => c.GetRun(Guid.NewGuid().ToString(), "full", default)),
        ("publish", new[] { "edit" }, c => c.Publish(Guid.NewGuid().ToString(), null, default)),
        ("rollback", new[] { "edit" }, c => c.Rollback("ftl-qualify", new(1), default)),
        ("test run", new[] { "create" }, c => c.StartTestRun(
            new(AgentSlug: "ftl-qualify", VersionId: null,
                Source: new("sample_files", new() { "agent-test/2026/11/14/" + new string('a', 32) + "_rfq.eml" }, null, null),
                Overrides: null, Fields: null), default)),
        ("test files", new[] { "create" }, c => c.UploadTestFiles(new(), default)),
        ("mapping suggest", new[] { "edit" }, c => c.MappingSuggest(new("form1", "ftl-qualify", null), default)),
        ("mapping validate", new[] { "edit" }, c => c.MappingValidate(new(new AgentNodeSettings { AgentSlug = "ftl-qualify" }), default)),
        ("draft get", new[] { "edit" }, c => c.DraftGet("ftl-qualify", default)),
        ("draft section get", new[] { "edit" }, c => c.DraftSectionGet("ftl-qualify", "skills", default)),
        ("draft section put", new[] { "edit" }, c => c.DraftSectionPut("ftl-qualify", "skills", new(JsonDocument.Parse("[]").RootElement, null, "v1-abc"), default)),
        ("draft history", new[] { "edit" }, c => c.DraftHistory("ftl-qualify", default)),
        ("draft diff", new[] { "edit" }, c => c.DraftDiff("ftl-qualify", null, null, default)),
        ("draft rollback", new[] { "edit" }, c => c.DraftRollback("ftl-qualify", new(1, null, "v2-abc", null), default)),
        ("draft settings get", new[] { "edit" }, c => c.DraftSettingsGet("ftl-qualify", default)),
        ("draft settings put", new[] { "manage" }, c => c.DraftSettingsPut("ftl-qualify", JsonDocument.Parse("{\"evaluation_gate\":true}").RootElement, default)),
        ("model get", new[] { "view" }, c => c.ModelGet("ftl-qualify", default)),
        ("draft audit", new[] { "edit" }, c => c.DraftAudit("ftl-qualify", null, default)),
        ("checks editor", new[] { "edit" }, c => c.ChecksEditor("ftl-qualify", default)),
        ("checks samples", new[] { "edit" }, c => c.ChecksSamples("ftl-qualify", null, default)),
        ("checks compile", new[] { "edit" }, c => c.ChecksCompile("ftl-qualify", JsonDocument.Parse("{\"builder\":{}}").RootElement, default)),
        ("checks test", new[] { "edit" }, c => c.ChecksTest("ftl-qualify", JsonDocument.Parse("{\"check\":{}}").RootElement, default)),
        ("tools get", new[] { "edit" }, c => c.ToolsGet("ftl-qualify", default)),
        ("formula tool test", new[] { "edit" }, c => c.FormulaToolTest("ftl-qualify", JsonDocument.Parse("{\"tool\":{}}").RootElement, default)),
        ("run history", new[] { "view" }, c => c.RunHistory("ftl-qualify", null, default)),
        ("test sets", new[] { "edit" }, c => c.TestSets("ftl-qualify", default)),
        ("save test case", new[] { "edit" }, c => c.SaveTestCase("ftl-qualify", JsonDocument.Parse("{\"name\":\"c\"}").RootElement, default)),
        ("formula tool put", new[] { "edit" }, c => c.FormulaToolPut("ftl-qualify", "budget_check", new(JsonDocument.Parse("{}").RootElement, null, null, "v1-abc"), default)),
        ("http tool test", new[] { "edit" }, c => c.HttpToolTest("ftl-qualify", JsonDocument.Parse("{\"tool\":{}}").RootElement, default)),
        ("http tool put", new[] { "edit" }, c => c.HttpToolPut("ftl-qualify", "exchange_rate", new(JsonDocument.Parse("{}").RootElement, null, null, "v1-abc"), default)),
        ("agent tool test", new[] { "edit" }, c => c.AgentToolTest("ftl-qualify", JsonDocument.Parse("{\"tool\":{}}").RootElement, default)),
        ("agent tool put", new[] { "edit" }, c => c.AgentToolPut("ftl-qualify", "ask_approvals", new(JsonDocument.Parse("{}").RootElement, null, null, "v1-abc"), default)),
        ("connected tool test", new[] { "edit" }, c => c.ConnectedToolTest("ftl-qualify", JsonDocument.Parse("{\"tool\":{}}").RootElement, default)),
        ("connected tool put", new[] { "edit" }, c => c.ConnectedToolPut("ftl-qualify", "quickbooks_pos", new(JsonDocument.Parse("{}").RootElement, null, null, "v1-abc"), default)),
        ("connected tool delete", new[] { "edit" }, c => c.ConnectedToolDelete("ftl-qualify", "quickbooks_pos", default)),
        ("upload document", new[] { "edit" }, c => c.UploadDocument("ftl-qualify", null, default)),
        ("tool settings get", new[] { "edit" }, c => c.ToolSettingsGet("ftl-qualify", default)),
        ("tool settings put", new[] { "manage" }, c => c.ToolSettingsPut("ftl-qualify", JsonDocument.Parse("{\"live_test_enabled\":true}").RootElement, default)),
    };

    private static IEnumerable<string[]> Subsets()
    {
        for (var mask = 0; mask < 1 << AllActions.Length; mask++)
            yield return AllActions.Where((_, i) => (mask & (1 << i)) != 0).ToArray();
    }

    [Fact]
    public async Task EveryEndpoint_IsAllowedExactlyWhenTheCallerHoldsEveryActionItNeeds_ForEverySubsetOfActions()
    {
        foreach (var (name, needs, call) in Endpoints)
        {
            foreach (var held in Subsets())
            {
                var client = new RecordingClient();
                var controller = Controller(client, new FakeAuthorizer(false, held));
                var status = StatusOf(await call(controller));
                var allowed = needs.All(held.Contains);
                if (allowed)
                    Assert.True(status != 403 && status != 404 && status != 401, $"{name} with [{string.Join(",", held)}] gave {status}");
                else
                {
                    Assert.True(status == 403, $"{name} with [{string.Join(",", held)}] gave {status}, expected 403");
                    Assert.Empty(client.Calls); // a refusal never reaches the agents
                }
            }
        }
    }

    [Fact]
    public async Task Staff_PassesEveryEndpointWithoutAnyRoleAction()
    {
        foreach (var (name, _, call) in Endpoints)
        {
            var status = StatusOf(await call(Controller(new RecordingClient(), new FakeAuthorizer(true))));
            Assert.True(status is not (403 or 404 or 401), $"{name} gave {status}");
        }
    }

    [Fact]
    public async Task ARefusalNamesTheMissingAction()
    {
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(false, "view")).StartTestRun(
            new("ftl-qualify", null, new("sample_files", new() { "x" }, null, null), null, null), default);
        var obj = Assert.IsType<ObjectResult>(result);
        Assert.Equal(403, obj.StatusCode);
        Assert.Equal("{ error = forbidden, action = create }", obj.Value!.ToString());
    }

    [Fact]
    public void TheRouteActionTable_IsConfigurationWithTheContractDefaults()
    {
        var options = new AgentBuilderOptions();
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.Publish));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.Rollback));
        Assert.Equal(new[] { "view", "manage" }, options.RequiredActions(AgentBuilderRoutes.RunGetFull));
        Assert.Equal(new[] { "create" }, options.RequiredActions(AgentBuilderRoutes.TestRuns));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.MappingValidate));
        // tightening is a table edit, not code
        options.RouteActions[AgentBuilderRoutes.Publish] = "approve";
        Assert.Equal(new[] { "approve" }, options.RequiredActions(AgentBuilderRoutes.Publish));
        // an unknown route key is closed by default
        Assert.Equal(new[] { "manage" }, options.RequiredActions("nope"));
    }

    [Fact]
    public async Task ChangingTheTable_ChangesWhoMayPublish_WithoutCodeChanges()
    {
        var options = Opts();
        options.RouteActions[AgentBuilderRoutes.Publish] = "approve";
        var id = Guid.NewGuid().ToString();
        var denied = await Controller(new RecordingClient(), new FakeAuthorizer(false, "view", "edit"), options).Publish(id, null, default);
        var allowed = await Controller(new RecordingClient(), new FakeAuthorizer(false, "approve"), options).Publish(id, null, default);
        Assert.Equal(403, StatusOf(denied));
        Assert.NotEqual(403, StatusOf(allowed));
    }

    // ---------------------------------------------------------------- flag, allow-list, status

    [Fact]
    public async Task FlagOff_OrTenantNotAllowed_TheRoutesDoNotExist_ButStatusAnswers()
    {
        foreach (var options in new[] { Opts(enabled: false), Opts(true, Guid.NewGuid().ToString()) })
        {
            var controller = Controller(new RecordingClient(), new FakeAuthorizer(true), options);
            Assert.Equal(404, StatusOf(await controller.ListAgents(null, default)));

            var status = Assert.IsType<OkObjectResult>(await controller.Status(default));
            var json = JsonSerializer.Serialize(status.Value);
            Assert.Contains("\"agentNode\":false", json);
            Assert.Contains("\"permissions\":[]", json);
        }
    }

    [Fact]
    public async Task Status_ReportsEnabledAllowedAndThePermissions()
    {
        var controller = Controller(new RecordingClient(), new FakeAuthorizer(false, "view", "edit"), Opts(true, Tenant.ToString()));
        var json = JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(await controller.Status(default)).Value);
        Assert.Contains("\"enabled\":true", json);
        Assert.Contains("\"tenantAllowed\":true", json);
        Assert.Contains("\"agentNode\":true", json);
        Assert.Contains("\"testRun\":false", json);   // needs create
        Assert.Contains("\"rerun\":true", json);      // needs edit
        Assert.Contains("\"permissions\":[\"view\",\"edit\"]", json);
    }

    [Fact]
    public async Task AgentsList_PassesManagedThrough_SoTheDesignerShowsAReleasedAgentReadOnly()
    {
        var client = new RecordingClient
        {
            Respond = _ => new AgentBuilderReply(200,
                """{"agents":[{"slug":"ap-invoice","name":"AP Invoice","status":"active","managed":true},{"slug":"own","name":"Own","status":"active"}]}"""),
        };
        var result = Assert.IsType<ObjectResult>(await Controller(client, new FakeAuthorizer(true), Opts(true)).ListAgents(null, default));
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(result.Value));
        var agents = doc.RootElement.GetProperty("agents");
        Assert.True(agents[0].GetProperty("managed").GetBoolean());
        Assert.False(agents[1].GetProperty("managed").GetBoolean());  // older agents service without the field: false
    }

    [Fact]
    public async Task EmptyAllowList_MeansEveryTenant()
    {
        Assert.NotEqual(404, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(true), Opts(true)).ListAgents(null, default)));
    }

    [Fact]
    public async Task ARequestForAnotherTenantThanTheTokensIsRefused()
    {
        var other = new FakeTenant { Id = Guid.NewGuid() };
        var client = new RecordingClient();
        var result = await Controller(client, new FakeAuthorizer(true), tenant: other).ListAgents(null, default);
        Assert.Equal(403, StatusOf(result));
        Assert.Empty(client.Calls);
    }

    // ---------------------------------------------------------------- header forgery

    [Fact]
    public async Task ClientSuppliedRoleKeyAndPermissionHeaders_AreNeverForwarded()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new StringContent("{\"agents\":[]}") } };
        var client = RealClient(handler);
        var controller = Controller(client, new FakeAuthorizer(false, "view"), configure: http =>
        {
            http.Request.Headers["X-Actor-Role"] = "staff";
            http.Request.Headers["X-Actor-Perms"] = "view,create,edit,delete,approve,export,manage";
            http.Request.Headers["X-Gateway-Key"] = "attacker-key";
            http.Request.Headers["X-Actor"] = "someone-else";
            http.Request.Headers["X-Tenant-Id"] = Tenant.ToString();
        });

        Assert.Equal(200, StatusOf(await controller.ListAgents(null, default)));

        var sent = handler.Request!;
        Assert.Equal(new[] { "tenant_user" }, sent.Headers.GetValues("X-Actor-Role").ToArray());
        Assert.Equal(new[] { "view" }, sent.Headers.GetValues("X-Actor-Perms").ToArray());
        Assert.Equal(new[] { Key }, sent.Headers.GetValues("X-Gateway-Key").ToArray());
        Assert.Equal(new[] { UserId.ToString("D") }, sent.Headers.GetValues("X-Actor").ToArray());
        Assert.Equal(new[] { Tenant.ToString("D") }, sent.Headers.GetValues("X-Tenant-Id").ToArray());
        Assert.StartsWith($"http://agents:8000/internal/agent-builder/tenants/{Tenant:D}/agents", sent.RequestUri!.ToString());
    }

    [Fact]
    public async Task StaffIsTheOnlyCallerSentAsStaff()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new StringContent("{\"agents\":[]}") } };
        await Controller(RealClient(handler), new FakeAuthorizer(true)).ListAgents(null, default);
        Assert.Equal("staff", handler.Request!.Headers.GetValues("X-Actor-Role").Single());
    }

    [Fact]
    public async Task ATenantAdminWithoutAnAction_IsNotSentAsTenantAdmin()
    {
        // The agents give tenant_admin every action; the API must not use that role so that removing an action from a profile holds.
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new StringContent("{\"agents\":[]}") } };
        await Controller(RealClient(handler), new FakeAuthorizer(false, "view")).ListAgents(null, default);
        Assert.NotEqual("tenant_admin", handler.Request!.Headers.GetValues("X-Actor-Role").Single());
    }

    // ---------------------------------------------------------------- body / path validation

    [Fact]
    public async Task TestRun_OnlyAcceptsFilesUploadedThroughTestFiles()
    {
        foreach (var path in new[] { "inbox/2026/a.pdf", "agent-test/../x.pdf", "/agent-test/2026/11/14/" + new string('a', 32) + "_a.pdf", "agent-test/2026/11/14/short_a.pdf" })
        {
            var client = new RecordingClient();
            var result = await Controller(client, new FakeAuthorizer(true)).StartTestRun(
                new("ftl-qualify", null, new("sample_files", new() { path }, null, null), null, null), default);
            Assert.Equal(400, StatusOf(result));
            Assert.Empty(client.Calls);
        }
    }

    [Fact]
    public async Task TestRun_SendsAnAsyncTestSourceRun_AndNeverATicketWrite()
    {
        var client = new RecordingClient
        {
            Respond = path => path == "agent-runs"
                ? new AgentBuilderReply(202, "{\"run_id\":\"r1\",\"status\":\"running\",\"mode\":\"async\"}")
                : new AgentBuilderReply(200, "{\"versions\":[{\"id\":\"v1\",\"number\":3,\"state\":\"published\"}]}"),
        };
        var file = "agent-test/2026/11/14/" + new string('a', 32) + "_rfq.eml";
        var result = await Controller(client, new FakeAuthorizer(true)).StartTestRun(
            new("ftl-qualify", null, new("sample_files", new() { file }, null, null), new(null, new() { ["v1"] = "warn" }), null), default);

        var json = JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Contains("\"writesToTicket\":false", json);
        Assert.Contains("\"version\":3", json);
        var run = client.Calls.Single(c => c.Path == "agent-runs");
        using var body = JsonDocument.Parse(run.Body!);
        Assert.Equal("async", body.RootElement.GetProperty("mode").GetString());
        Assert.Equal("test", body.RootElement.GetProperty("source").GetProperty("kind").GetString());
        Assert.Equal(file, body.RootElement.GetProperty("inputs").GetProperty("files")[0].GetProperty("blob_path").GetString());
        Assert.Equal("warn", body.RootElement.GetProperty("overrides").GetProperty("validator_severity").GetProperty("v1").GetString());
    }

    [Fact]
    public async Task ATicketReadonlyTestRun_NeedsTheEngine_ElseIsUnavailable()
    {
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(true)).StartTestRun(
            new("ftl-qualify", null, new("ticket_readonly", null, Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), "node1"), null, null), default);
        Assert.Equal(503, StatusOf(result));
    }

    [Fact]
    public async Task RunDetailFull_NeedsManageAsWell()
    {
        var id = Guid.NewGuid().ToString();
        Assert.Equal(403, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view")).GetRun(id, "full", default)));
        Assert.NotEqual(403, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view")).GetRun(id, "summary", default)));
        Assert.Equal(422, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(true)).GetRun(id, "bogus", default)));
        Assert.Equal(404, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(true)).GetRun("not-a-guid", "summary", default)));
    }

    [Fact]
    public async Task PublishGateRefusal_PassesThroughAsThe409TheContractDescribes()
    {
        var client = new RecordingClient
        {
            Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"publish_gate_failed\",\"reasons\":[\"critical pass rate 50% is below 59%\"]}}"),
        };
        var result = await Controller(client, new FakeAuthorizer(false, "view", "edit")).Publish(Guid.NewGuid().ToString(), null, default);
        var content = Assert.IsType<ContentResult>(result);
        Assert.Equal(409, content.StatusCode);
        using var doc = JsonDocument.Parse(content.Content!);
        Assert.Equal("publish_gate_failed", doc.RootElement.GetProperty("error").GetString());
        Assert.Equal(1, doc.RootElement.GetProperty("reasons").GetArrayLength());
    }

    [Fact]
    public async Task MappingEndpoints_Return503WhenNoMapperIsRegistered()
    {
        var c = Controller(new RecordingClient(), new FakeAuthorizer(true));
        Assert.Equal(503, StatusOf(await c.MappingSuggest(new("f", "ftl-qualify", null), default)));
        Assert.Equal(503, StatusOf(await c.MappingValidate(new(new AgentNodeSettings { AgentSlug = "ftl-qualify" }), default)));
    }

    [Fact]
    public async Task MappingEndpoints_DelegateToTheMapper()
    {
        var mapper = new FakeMapper();
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection().AddSingleton<IAgentOutputMapper>(mapper).BuildServiceProvider();
        var client = new RecordingClient
        {
            Respond = path => path.EndsWith("/summary")
                ? new AgentBuilderReply(200, "{\"output_schema\":{\"type\":\"object\",\"properties\":{\"a\":{}}}}")
                : new AgentBuilderReply(200, "{\"versions\":[{\"id\":\"00000000-0000-4000-8000-0000000000a1\",\"number\":1,\"state\":\"published\"}]}"),
        };
        var controller = Controller(client, new FakeAuthorizer(false, "edit"), services: services);

        var suggest = Assert.IsType<OkObjectResult>(await controller.MappingSuggest(new("form1", "ftl-qualify", null), default));
        Assert.Equal("form1", mapper.SuggestedFor);
        Assert.Contains("\"unmappedOutputPaths\":[\"a\"]", JsonSerializer.Serialize(suggest.Value));

        var validate = Assert.IsType<OkObjectResult>(await controller.MappingValidate(new(new AgentNodeSettings { AgentSlug = "ftl-qualify" }), default));
        Assert.Contains("unmapped_required_field", JsonSerializer.Serialize(validate.Value));
    }

    // ---------------------------------------------------------------- form binding and mapping editor (P4-5)

    [Fact]
    public async Task MappingEditorEndpoints_AreGatedLikeTheirMappingTwins_And503WithoutTheEditor()
    {
        foreach (var held in new[] { Array.Empty<string>(), new[] { "view" } })
        {
            var denied = Controller(new RecordingClient(), new FakeAuthorizer(false, held));
            Assert.Equal(403, StatusOf(await denied.MappingFormSchema(new("f1"), default)));
            Assert.Equal(403, StatusOf(await denied.MappingPreview(new(new AgentNodeSettings { AgentSlug = "ftl-qualify", Form = new() { FormId = "f1" } }, Guid.NewGuid().ToString()), default)));
        }

        var c = Controller(new RecordingClient(), new FakeAuthorizer(false, "edit"));
        Assert.Equal(503, StatusOf(await c.MappingFormSchema(new("f1"), default)));
    }

    [Fact]
    public async Task MappingPreview_UsesTheRunOutput_RefusesAnotherAgentsRun_AndAnOutputlessRun()
    {
        var editor = new FakeEditor();
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection().AddSingleton<IAgentMappingEditor>(editor).BuildServiceProvider();
        var run = "{\"run\":{\"agent\":\"ftl-qualify\",\"status\":\"succeeded\",\"output\":{\"vendor\":\"A\"}}}";
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, run) };
        var controller = Controller(client, new FakeAuthorizer(false, "edit"), services: services);
        var node = new AgentNodeSettings { AgentSlug = "ftl-qualify", Form = new AgentNodeForm { FormId = "f1" } };
        var id = Guid.NewGuid().ToString();

        var ok = Assert.IsType<OkObjectResult>(await controller.MappingPreview(new(node, id), default));
        Assert.Equal("A", editor.Seen.GetProperty("vendor").GetString());
        Assert.Contains("\"outputFromReview\":false", JsonSerializer.Serialize(ok.Value));
        Assert.Equal($"agent-runs/{id}?detail=summary", Assert.Single(client.Calls).Path);

        Assert.Equal(422, StatusOf(await controller.MappingPreview(new(node with { AgentSlug = "other" }, id), default)));

        var review = "{\"run\":{\"agent\":\"ftl-qualify\",\"output\":null,\"review\":{\"rejected_output\":{\"vendor\":\"B\"}}}}";
        var c2 = Controller(new RecordingClient { Respond = _ => new AgentBuilderReply(200, review) }, new FakeAuthorizer(false, "edit"), services: services);
        var fromReview = Assert.IsType<OkObjectResult>(await c2.MappingPreview(new(node, id), default));
        Assert.Contains("\"outputFromReview\":true", JsonSerializer.Serialize(fromReview.Value));

        var none = "{\"run\":{\"agent\":\"ftl-qualify\",\"output\":null,\"review\":null}}";
        var c3 = Controller(new RecordingClient { Respond = _ => new AgentBuilderReply(200, none) }, new FakeAuthorizer(false, "edit"), services: services);
        Assert.Equal(422, StatusOf(await c3.MappingPreview(new(node, id), default)));
        Assert.Equal(400, StatusOf(await controller.MappingPreview(new(node, "not-a-guid"), default)));
    }

    private sealed class FakeEditor : IAgentMappingEditor
    {
        public JsonElement Seen { get; private set; }
        public Task<AgentFormSchema> DeriveFormSchemaAsync(string formId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentMappingPreview> PreviewAsync(AgentMappingPreviewRequest request, CancellationToken cancellationToken = default)
        {
            Seen = request.Output;
            return Task.FromResult(new AgentMappingPreview([], []));
        }
    }

    // ---------------------------------------------------------------- draft / save (P4-0)

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement;

    [Fact]
    public async Task DraftSave_SendsTheValueNoteAndEtagToTheAgents_AndAuditsWithoutTheText()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"etag\":\"v3-ab\",\"outcome\":\"published\"}") };
        var controller = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        var result = await controller.DraftSectionPut("ftl-qualify", "instructions", new(Json("\"New instructions\""), "Shorter", "\"v2-0123456789abcdef\""), default);
        Assert.Equal(200, StatusOf(result));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Put, call.Method);
        Assert.Equal("agents/ftl-qualify/draft/sections/instructions", call.Path);
        using var body = JsonDocument.Parse(call.Body!);
        Assert.Equal("New instructions", body.RootElement.GetProperty("value").GetString());
        Assert.Equal("Shorter", body.RootElement.GetProperty("note").GetString());
        Assert.Equal("v2-0123456789abcdef", body.RootElement.GetProperty("etag").GetString()); // quotes stripped
        Assert.Equal("ftl-qualify", call.Caller.UserId == UserId.ToString("D") ? "ftl-qualify" : "wrong user"); // the actor is the token user
    }

    [Fact]
    public async Task DraftSave_TheIfMatchHeaderIsAcceptedAndAMissingOrMalformedEtagNeverReachesTheAgents()
    {
        var client = new RecordingClient();
        var withHeader = Controller(client, new FakeAuthorizer(false, "edit"), configure: http => http.Request.Headers["If-Match"] = "W/\"v4-aaaa\"");
        Assert.Equal(200, StatusOf(await withHeader.DraftSectionPut("ftl-qualify", "rules", new(Json("[]"), null, null), default)));
        using (var body = JsonDocument.Parse(client.Calls[0].Body!))
            Assert.Equal("v4-aaaa", body.RootElement.GetProperty("etag").GetString());

        client.Calls.Clear();
        var plain = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(422, StatusOf(await plain.DraftSectionPut("ftl-qualify", "rules", new(Json("[]"), null, null), default)));
        Assert.Equal(422, StatusOf(await plain.DraftSectionPut("ftl-qualify", "rules", new(Json("[]"), null, "not an etag"), default)));
        Assert.Equal(422, StatusOf(await plain.DraftRollback("ftl-qualify", new(1, null, null, null), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task DraftSave_ReadOnlySectionsUnknownSectionsAndBadSlugsNeverReachTheAgents()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(true));
        foreach (var section in new[] { "knowledge", "tables", "tools", "records" })
            Assert.Equal(422, StatusOf(await controller.DraftSectionPut("ftl-qualify", section, new(Json("[]"), null, "v1-a"), default)));
        Assert.Equal(404, StatusOf(await controller.DraftSectionPut("ftl-qualify", "nope", new(Json("[]"), null, "v1-a"), default)));
        Assert.Equal(404, StatusOf(await controller.DraftSectionPut("Bad Slug!", "skills", new(Json("[]"), null, "v1-a"), default)));
        Assert.Equal(404, StatusOf(await controller.DraftSectionGet("ftl-qualify", "nope", default)));
        Assert.Equal(400, StatusOf(await controller.DraftSectionPut("ftl-qualify", "skills", new(null, null, "v1-a"), default)));
        Assert.Equal(400, StatusOf(await controller.DraftDiff("ftl-qualify", 0, null, default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task FormulaTools_ProxyWithEditAccess_RequireAnEtag_AndRefuseBadNames()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        Assert.Equal(200, StatusOf(await controller.ToolsGet("ftl-quote", default)));
        Assert.Equal(200, StatusOf(await controller.FormulaToolTest("ftl-quote", Json("{\"tool\":{},\"inputs\":{}}"), default)));
        Assert.Equal(200, StatusOf(await controller.FormulaToolPut("ftl-quote", "budget_check", new(Json("{\"name\":\"budget_check\"}"), true, "Add", "v2-aa"), default)));
        Assert.Equal(200, StatusOf(await controller.DraftSectionPut("ftl-quote", "formula_tools", new(Json("[]"), null, "v2-aa"), default)));
        Assert.Equal(new[] { "agents/ftl-quote/draft/tools", "agents/ftl-quote/draft/tools/formula/test", "agents/ftl-quote/draft/tools/formula/budget_check",
            "agents/ftl-quote/draft/sections/formula_tools" }, client.Calls.Select(c => c.Path).ToArray());
        Assert.Equal(HttpMethod.Put, client.Calls[2].Method);
        Assert.Contains("\"required\":true", client.Calls[2].Body);

        client.Calls.Clear();
        Assert.Equal(422, StatusOf(await controller.FormulaToolPut("ftl-quote", "budget_check", new(Json("{}"), null, null, null), default)));
        Assert.Equal(400, StatusOf(await controller.FormulaToolPut("ftl-quote", "budget_check", new(null, null, null, "v2-aa"), default)));
        Assert.Equal(404, StatusOf(await controller.FormulaToolPut("ftl-quote", "Bad Name", new(Json("{}"), null, null, "v2-aa"), default)));
        Assert.Equal(404, StatusOf(await controller.FormulaToolDelete("Bad Slug!", "budget_check", default)));
        Assert.Equal(422, StatusOf(await controller.FormulaToolDelete("ftl-quote", "budget_check", default))); // no If-Match header on this request
        Assert.Equal(400, StatusOf(await controller.FormulaToolTest("ftl-quote", Json("[]"), default)));
        Assert.Empty(client.Calls);

        var viewOnly = Controller(client, new FakeAuthorizer(false, "view"));
        Assert.Equal(403, StatusOf(await viewOnly.FormulaToolTest("ftl-quote", Json("{}"), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task WebServiceAndAgentTools_ProxyWithEditAccess_RequireAnEtag_AndTheSwitchesNeedManage()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        Assert.Equal(200, StatusOf(await controller.HttpToolTest("ftl-quote", Json("{\"tool\":{},\"inputs\":{},\"live\":true}"), default)));
        Assert.Equal(200, StatusOf(await controller.HttpToolPut("ftl-quote", "exchange_rate", new(Json("{\"name\":\"exchange_rate\"}"), true, "Add", "v2-aa"), default)));
        Assert.Equal(200, StatusOf(await controller.AgentToolTest("ftl-quote", Json("{\"tool\":{},\"run\":true}"), default)));
        Assert.Equal(200, StatusOf(await controller.AgentToolPut("ftl-quote", "ask_approvals", new(Json("{\"name\":\"ask_approvals\"}"), null, null, "v2-aa"), default)));
        Assert.Equal(200, StatusOf(await controller.ToolSettingsGet("ftl-quote", default)));
        Assert.Equal(200, StatusOf(await controller.ConnectedToolTest("ftl-quote", Json("{\"tool\":{},\"value\":\"1001\"}"), default)));
        Assert.Equal(200, StatusOf(await controller.ConnectedToolPut("ftl-quote", "quickbooks_pos", new(Json("{\"name\":\"quickbooks_pos\"}"), null, null, "v2-aa"), default)));
        Assert.Equal(new[] { "agents/ftl-quote/draft/tools/http/test", "agents/ftl-quote/draft/tools/http/exchange_rate", "agents/ftl-quote/draft/tools/agent/test",
            "agents/ftl-quote/draft/tools/agent/ask_approvals", "agents/ftl-quote/draft/tools/settings", "agents/ftl-quote/draft/tools/connected/test",
            "agents/ftl-quote/draft/tools/connected/quickbooks_pos" }, client.Calls.Select(c => c.Path).ToArray());
        Assert.Equal(HttpMethod.Put, client.Calls[1].Method);
        Assert.Contains("\"required\":true", client.Calls[1].Body);
        Assert.Contains("\"live\":true", client.Calls[0].Body);

        client.Calls.Clear();
        Assert.Equal(422, StatusOf(await controller.HttpToolPut("ftl-quote", "exchange_rate", new(Json("{}"), null, null, null), default)));
        Assert.Equal(400, StatusOf(await controller.AgentToolPut("ftl-quote", "ask_approvals", new(null, null, null, "v2-aa"), default)));
        Assert.Equal(404, StatusOf(await controller.HttpToolPut("ftl-quote", "Bad Name", new(Json("{}"), null, null, "v2-aa"), default)));
        Assert.Equal(404, StatusOf(await controller.AgentToolDelete("Bad Slug!", "ask_approvals", default)));
        Assert.Equal(422, StatusOf(await controller.HttpToolDelete("ftl-quote", "exchange_rate", default))); // no If-Match header on this request
        Assert.Equal(400, StatusOf(await controller.HttpToolTest("ftl-quote", Json("[]"), default)));
        Assert.Empty(client.Calls);

        // the switches need manage; only the two known booleans are passed on
        Assert.Equal(403, StatusOf(await controller.ToolSettingsPut("ftl-quote", Json("{\"live_test_enabled\":true}"), default)));
        var admin = Controller(client, new FakeAuthorizer(false, "view", "edit", "manage"));
        Assert.Equal(422, StatusOf(await admin.ToolSettingsPut("ftl-quote", Json("{\"live_test_enabled\":\"yes\"}"), default)));
        Assert.Equal(200, StatusOf(await admin.ToolSettingsPut("ftl-quote", Json("{\"live_test_enabled\":true,\"allow_insecure_http\":false,\"other\":1}"), default)));
        Assert.Single(client.Calls);
        Assert.Equal("{\"allow_insecure_http\":false,\"live_test_enabled\":true}", client.Calls[0].Body);

        var viewOnly = Controller(client, new FakeAuthorizer(false, "view"));
        client.Calls.Clear();
        Assert.Equal(403, StatusOf(await viewOnly.HttpToolTest("ftl-quote", Json("{}"), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task Checks_SaveIsTheSectionPut_AndTheEditorHelpersProxyWithEditAccessOnly()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "view", "edit"));
        Assert.Equal(200, StatusOf(await controller.DraftSectionPut("ftl-quote", "checks", new(Json("[{\"id\":\"A\",\"expect\":\"true\"}]"), "New check", "v2-aa"), default)));
        Assert.Equal(200, StatusOf(await controller.ChecksEditor("ftl-quote", default)));
        Assert.Equal(200, StatusOf(await controller.ChecksSamples("ftl-quote", 500, default)));
        Assert.Equal(200, StatusOf(await controller.ChecksCompile("ftl-quote", Json("{\"builder\":{}}"), default)));
        Assert.Equal(200, StatusOf(await controller.ChecksTest("ftl-quote", Json("{\"check\":{},\"output\":{}}"), default)));
        Assert.Equal(new[] { "agents/ftl-quote/draft/sections/checks", "agents/ftl-quote/draft/checks/editor", "agents/ftl-quote/draft/checks/samples?limit=100",
            "agents/ftl-quote/draft/checks/compile", "agents/ftl-quote/draft/checks/test" }, client.Calls.Select(c => c.Path).ToArray());
        Assert.Equal(HttpMethod.Post, client.Calls[4].Method);
        Assert.Contains("\"output\"", client.Calls[4].Body);

        Assert.Equal(404, StatusOf(await controller.ChecksEditor("Bad Slug!", default)));
        Assert.Equal(400, StatusOf(await controller.ChecksTest("ftl-quote", Json("[]"), default)));
        client.Calls.Clear();
        var viewOnly = Controller(client, new FakeAuthorizer(false, "view"));
        Assert.Equal(403, StatusOf(await viewOnly.ChecksTest("ftl-quote", Json("{}"), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task DraftSave_AStaleEtagAnd422IssuesPassThroughAsTheBodiesTheContractDescribes()
    {
        var stale = "{\"detail\":{\"error\":\"stale_etag\",\"current_etag\":\"v5-ff\",\"detail\":\"changed\"}}";
        var controller = Controller(new RecordingClient { Respond = _ => new AgentBuilderReply(409, stale) }, new FakeAuthorizer(false, "edit"));
        var content = Assert.IsType<ContentResult>(await controller.DraftSectionPut("ftl-qualify", "skills", new(Json("[]"), null, "v1-a"), default));
        Assert.Equal(409, content.StatusCode);
        using var doc = JsonDocument.Parse(content.Content!);
        Assert.Equal("stale_etag", doc.RootElement.GetProperty("error").GetString());
        Assert.Equal("v5-ff", doc.RootElement.GetProperty("current_etag").GetString());
    }

    [Fact]
    public async Task DraftRollback_SendsTheVersionEtagAndDiscardFlag()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(400, StatusOf(await controller.DraftRollback("ftl-qualify", new(null, null, "v1-a", null), default)));
        Assert.Equal(200, StatusOf(await controller.DraftRollback("ftl-qualify", new(2, "Back", "v3-ab", true), default)));
        using var body = JsonDocument.Parse(Assert.Single(client.Calls).Body!);
        Assert.Equal(2, body.RootElement.GetProperty("version").GetInt32());
        Assert.True(body.RootElement.GetProperty("discard_pending_draft").GetBoolean());
        Assert.Equal("Back", body.RootElement.GetProperty("note").GetString());
    }

    [Fact]
    public void DraftRollbackRequest_ReadsTheSnakeCaseDiscardFlagTheEditorAndMcpSend()
    {
        var request = JsonSerializer.Deserialize<AgentBuilderController.DraftRollbackRequest>(
            "{\"version\":8,\"etag\":\"v2-a\",\"discard_pending_draft\":true}", new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Equal(8, request!.Version);
        Assert.True(request.DiscardPendingDraft);
    }

    [Fact]
    public async Task DraftSettings_NeedManage_AndOnlyTakeTrueFalseOrNull()
    {
        var client = new RecordingClient();
        Assert.Equal(403, StatusOf(await Controller(client, new FakeAuthorizer(false, "view", "edit")).DraftSettingsPut("ftl-qualify", Json("{\"evaluation_gate\":true}"), default)));
        var controller = Controller(client, new FakeAuthorizer(false, "manage"));
        Assert.Equal(422, StatusOf(await controller.DraftSettingsPut("ftl-qualify", Json("{\"evaluation_gate\":\"yes\"}"), default)));
        Assert.Equal(422, StatusOf(await controller.DraftSettingsPut("ftl-qualify", Json("{}"), default)));
        Assert.Empty(client.Calls);
        Assert.Equal(200, StatusOf(await controller.DraftSettingsPut("ftl-qualify", Json("{\"evaluation_gate\":null}"), default)));
        Assert.Equal("{\"evaluation_gate\":null}", client.Calls[0].Body);
    }

    [Fact]
    public async Task DraftDiffAndAudit_BuildTheQueryFromNumbersOnly()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        await controller.DraftDiff("ftl-qualify", 2, 5, default);
        await controller.DraftDiff("ftl-qualify", null, null, default);
        await controller.DraftAudit("ftl-qualify", 9999, default);
        Assert.Equal(new[] { "agents/ftl-qualify/draft/diff?from=2&to=5", "agents/ftl-qualify/draft/diff", "agents/ftl-qualify/draft/audit?limit=200" }, client.Calls.Select(c => c.Path));
    }

    [Fact]
    public async Task DraftGet_AddsTheNumberOfWorkflowsThatUseTheAgent()
    {
        var agentNode = (string slug, string policy, int? pinned) =>
            "{\"Blocks\":[{\"Id\":\"a1\",\"Name\":\"Triage\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"" + slug + "\",\"versionPolicy\":\"" + policy + "\"" +
            (pinned != null ? ",\"pinnedVersion\":" + pinned : "") + "}}},{\"Id\":\"a2\",\"Name\":\"Second\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"" + slug + "\"}}}]}";
        var one = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Intake", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var two = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Onboarding", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var other = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Unrelated", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var json = new Dictionary<Guid, string>
        {
            [one.Id] = agentNode("ftl-qualify", "latest", null),   // two nodes on the agent: still one workflow
            [two.Id] = agentNode("FTL-Qualify", "pinned", 3),
            [other.Id] = agentNode("document-preparation", "latest", null),
        };
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, _) => name == "ListAsync"
                ? Task.FromResult<IReadOnlyList<SaaSApp.Workflow.Domain.Entities.Workflow>>(new[] { one, two, other }) : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, args) => name == "GetWorkflowJsonAsync"
                ? Task.FromResult<string?>(json[(Guid)args[0]!]) : throw new NotSupportedException(name)))
            .BuildServiceProvider();
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"etag\":\"v1-aa\",\"sections\":{}}") };
        var content = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit"), services: services).DraftGet("ftl-qualify", default));
        using var doc = JsonDocument.Parse(content.Content!);
        Assert.Equal("v1-aa", doc.RootElement.GetProperty("etag").GetString());
        var used = doc.RootElement.GetProperty("used_by");
        Assert.Equal(2, used.GetProperty("count").GetInt32());
        var items = used.GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(new[] { "Intake", "Onboarding" }, items.Select(i => i.GetProperty("workflow_name").GetString()));
        Assert.Equal("Triage", items[0].GetProperty("node_name").GetString());
        Assert.Equal("pinned", items[1].GetProperty("version_policy").GetString());
        Assert.Equal(3, items[1].GetProperty("pinned_version").GetInt32());
    }

    [Fact]
    public async Task DraftGet_ListsEachStepWithTheTablesItReads()
    {
        const string workflowJson =
            "{\"Blocks\":[" +
            "{\"Id\":\"a1\",\"Name\":\"AP AGENT 1\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"ap-invoice\",\"recordSources\":{\"po_master\":\"table:11111111-1111-1111-1111-111111111111\",\"gl_master\":\" \"}}}}," +
            "{\"Id\":\"a2\",\"Name\":\"AP check\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"ap-invoice\"}}}]}";
        var ap = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Accounts Payable", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, _) => name == "ListAsync"
                ? Task.FromResult<IReadOnlyList<SaaSApp.Workflow.Domain.Entities.Workflow>>(new[] { ap }) : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, _) => name == "GetWorkflowJsonAsync"
                ? Task.FromResult<string?>(workflowJson) : throw new NotSupportedException(name)))
            .BuildServiceProvider();
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"etag\":\"v1-aa\"}") };
        var content = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit"), services: services).DraftGet("ap-invoice", default));
        using var doc = JsonDocument.Parse(content.Content!);
        var item = Assert.Single(doc.RootElement.GetProperty("used_by").GetProperty("items").EnumerateArray());
        Assert.Equal(ap.Id.ToString("D"), item.GetProperty("workflow_id").GetString());
        var steps = item.GetProperty("steps").EnumerateArray().ToList();
        Assert.Equal(new[] { "AP AGENT 1", "AP check" }, steps.Select(s => s.GetProperty("node_name").GetString()));
        Assert.Equal(new[] { "a1", "a2" }, steps.Select(s => s.GetProperty("activity_id").GetString()));
        var sources = steps[0].GetProperty("record_sources");
        Assert.Equal("table:11111111-1111-1111-1111-111111111111", sources.GetProperty("po_master").GetString());
        Assert.False(sources.TryGetProperty("gl_master", out _)); // a blank choice is the agent default, not a table
        Assert.Empty(steps[1].GetProperty("record_sources").EnumerateObject());
    }

    private const string TwoStepWorkflow =
        "{\"Name\":\"AP\",\"Blocks\":[" +
        "{\"Id\":\"a1\",\"Name\":\"AP AGENT 1\",\"Settings\":{\"other\":1,\"agentNode\":{\"agentSlug\":\"ap-invoice\",\"pinnedVersion\":3,\"recordSources\":{\"po_master\":\"table:11111111-1111-1111-1111-111111111111\"}}}}," +
        "{\"Id\":\"b1\",\"Name\":\"Other agent\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"summary\",\"recordSources\":{\"po_master\":\"table:22222222-2222-2222-2222-222222222222\"}}}}]}";

    private static (IServiceProvider Services, List<string> Saved, SaaSApp.Workflow.Domain.Entities.Workflow Workflow) StepTablesServices(string json)
    {
        var wf = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Accounts Payable", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var saved = new List<string>();
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, args) => name == "GetByIdAsync"
                ? Task.FromResult<SaaSApp.Workflow.Domain.Entities.Workflow?>((Guid)args[0]! == wf.Id ? wf : null) : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, args) => name switch
            {
                "GetWorkflowJsonAsync" => Task.FromResult<string?>(json),
                "SaveWorkflowJsonAsync" => SaveAndReturn(saved, (string)args[1]!),
                _ => throw new NotSupportedException(name),
            }))
            .BuildServiceProvider();
        return (services, saved, wf);
    }

    private static Task SaveAndReturn(List<string> saved, string json)
    {
        saved.Add(json);
        return Task.CompletedTask;
    }

    private static AgentBuilderController.StepRecordSourcesRequest Sources(params (string Master, string? Source)[] pairs) =>
        new(pairs.ToDictionary(p => p.Master, p => p.Source));

    private static RecordingClient CopiesClient() => new()
    {
        Respond = path => path.Contains("workflow-copies")
            ? new AgentBuilderReply(200, "{\"copies\":[{\"copy_slug\":\"ap-invoice-wf-1\"}]}")
            : new AgentBuilderReply(200, "{\"etag\":\"v1-aa\"}"),
    };

    private const string CopyWorkflow =
        "{\"Blocks\":[{\"Id\":\"c1\",\"Name\":\"AP Agent\",\"Settings\":{\"agentNode\":{\"agentSlug\":\"ap-invoice-wf-1\",\"recordSources\":{\"po_master\":\"table:11111111-1111-1111-1111-111111111111\"}}}}]}";

    [Fact]
    public async Task DraftGet_ListsAStepThatRunsTheWorkflowsOwnCopy()
    {
        var ap = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Accounts Payable", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, _) => name == "ListAsync"
                ? Task.FromResult<IReadOnlyList<SaaSApp.Workflow.Domain.Entities.Workflow>>(new[] { ap }) : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, _) => name == "GetWorkflowJsonAsync"
                ? Task.FromResult<string?>(CopyWorkflow) : throw new NotSupportedException(name)))
            .BuildServiceProvider();
        var content = Assert.IsType<ContentResult>(await Controller(CopiesClient(), new FakeAuthorizer(false, "edit"), services: services).DraftGet("ap-invoice", default));
        using var doc = JsonDocument.Parse(content.Content!);
        var step = Assert.Single(Assert.Single(doc.RootElement.GetProperty("used_by").GetProperty("items").EnumerateArray()).GetProperty("steps").EnumerateArray());
        Assert.True(step.GetProperty("own_copy").GetBoolean());
        Assert.Equal("c1", step.GetProperty("activity_id").GetString());
    }

    [Fact]
    public async Task StepRecordSourcesPut_ChangesAStepThatRunsTheWorkflowsOwnCopy()
    {
        var (services, saved, wf) = StepTablesServices(CopyWorkflow);
        var result = await Controller(CopiesClient(), new FakeAuthorizer(false, "edit"), services: services)
            .StepRecordSourcesPut("ap-invoice", wf.Id, "c1", Sources(("po_master", "table:33333333-3333-3333-3333-333333333333")), default);

        Assert.IsType<OkObjectResult>(result);
        Assert.Contains("33333333-3333-3333-3333-333333333333", Assert.Single(saved));
    }

    [Fact]
    public async Task StepRecordSourcesPut_ChangesOnlyThatStepsTables()
    {
        var (services, saved, wf) = StepTablesServices(TwoStepWorkflow);
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(false, "edit"), services: services)
            .StepRecordSourcesPut("ap-invoice", wf.Id, "a1", Sources(("po_master", "table:33333333-3333-3333-3333-333333333333"), ("gl_master", " ")), default);

        Assert.IsType<OkObjectResult>(result);
        using var doc = JsonDocument.Parse(Assert.Single(saved));
        var blocks = doc.RootElement.GetProperty("Blocks");
        var mine = blocks[0].GetProperty("Settings");
        Assert.Equal(1, mine.GetProperty("other").GetInt32());
        Assert.Equal(3, mine.GetProperty("agentNode").GetProperty("pinnedVersion").GetInt32());
        var sources = mine.GetProperty("agentNode").GetProperty("recordSources");
        Assert.Equal("table:33333333-3333-3333-3333-333333333333", sources.GetProperty("po_master").GetString());
        Assert.False(sources.TryGetProperty("gl_master", out _)); // blank = the agent's default
        // The other step keeps its table.
        Assert.Equal("table:22222222-2222-2222-2222-222222222222",
            blocks[1].GetProperty("Settings").GetProperty("agentNode").GetProperty("recordSources").GetProperty("po_master").GetString());
    }

    [Fact]
    public async Task StepRecordSourcesPut_RefusesAStepOfAnotherAgent()
    {
        var (services, saved, wf) = StepTablesServices(TwoStepWorkflow);
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(false, "edit"), services: services)
            .StepRecordSourcesPut("ap-invoice", wf.Id, "b1", Sources(("po_master", "table:33333333-3333-3333-3333-333333333333")), default);

        Assert.IsType<NotFoundObjectResult>(result);
        Assert.Empty(saved);
    }

    [Fact]
    public async Task StepRecordSourcesPut_UnknownWorkflowIsNotFound()
    {
        var (services, saved, _) = StepTablesServices(TwoStepWorkflow);
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(false, "edit"), services: services)
            .StepRecordSourcesPut("ap-invoice", Guid.NewGuid(), "a1", Sources(("po_master", "table:x")), default);

        Assert.IsType<NotFoundObjectResult>(result);
        Assert.Empty(saved);
    }

    [Fact]
    public async Task StepRecordSourcesPut_NeedsEditRights()
    {
        var (services, saved, wf) = StepTablesServices(TwoStepWorkflow);
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(false, "view"), services: services)
            .StepRecordSourcesPut("ap-invoice", wf.Id, "a1", Sources(("po_master", "table:x")), default);

        Assert.IsNotType<OkObjectResult>(result);
        Assert.Empty(saved);
    }

    [Fact]
    public async Task DraftGet_CountsAWorkflowWhoseConversationalFormNamesTheAgent()
    {
        var chat = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Purchase chat", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var plainForm = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Classic form", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        var broken = SaaSApp.Workflow.Domain.Entities.Workflow.Create(Tenant, "Broken form", null, SaaSApp.Workflow.Domain.Enums.TriggerType.Manual, UserId);
        chat.SetInitiateLinks(null, "chat", UserId);
        plainForm.SetInitiateLinks(null, "classic", UserId);
        broken.SetInitiateLinks(null, "broken", UserId);
        var form = (string layout) => "{\"settings\":{\"general\":{\"layout\":\"" + layout + "\",\"chatAgent\":\"Purchase-Chat\"}}}";
        var services = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, _) => name == "ListAsync"
                ? Task.FromResult<IReadOnlyList<SaaSApp.Workflow.Domain.Entities.Workflow>>(new[] { broken, chat, plainForm }) : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, _) => name == "GetWorkflowJsonAsync"
                ? Task.FromResult<string?>("{\"Blocks\":[]}") : throw new NotSupportedException(name)))
            .AddSingleton(StubProxy.Create<IFormJsonStorageService>((_, args) => (string)args[0]! switch
            {
                "chat" => Task.FromResult<string?>(form("CONVERSATIONAL")),
                "classic" => Task.FromResult<string?>(form("CLASSIC")),
                _ => throw new InvalidOperationException("storage down"),
            }))
            .BuildServiceProvider();
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"etag\":\"v1-aa\"}") };
        var content = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit"), services: services).DraftGet("purchase-chat", default));
        using var doc = JsonDocument.Parse(content.Content!);
        var used = doc.RootElement.GetProperty("used_by");
        Assert.Equal(1, used.GetProperty("count").GetInt32());
        var item = Assert.Single(used.GetProperty("items").EnumerateArray());
        Assert.Equal("Purchase chat", item.GetProperty("workflow_name").GetString());
        Assert.Equal("Conversational form", item.GetProperty("node_name").GetString());
    }

    [Fact]
    public async Task DraftGet_WithoutWorkflowServicesOrWhenTheyFail_UsedByIsNullAndTheViewStillAnswers()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"etag\":\"v1-aa\"}") };
        var plain = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit")).DraftGet("ftl-qualify", default));
        Assert.Equal(JsonValueKind.Null, JsonDocument.Parse(plain.Content!).RootElement.GetProperty("used_by").ValueKind);

        var failing = new Microsoft.Extensions.DependencyInjection.ServiceCollection()
            .AddSingleton(StubProxy.Create<IWorkflowRepository>((name, _) => throw new InvalidOperationException("db down")))
            .AddSingleton(StubProxy.Create<IWorkflowJsonStorageService>((name, _) => throw new InvalidOperationException("storage down")))
            .BuildServiceProvider();
        var result = Assert.IsType<ContentResult>(await Controller(client, new FakeAuthorizer(false, "edit"), services: failing).DraftGet("ftl-qualify", default));
        Assert.Equal(200, result.StatusCode);
        Assert.Equal(JsonValueKind.Null, JsonDocument.Parse(result.Content!).RootElement.GetProperty("used_by").ValueKind);
    }

    [Fact]
    public void TheDraftRouteDefaults_AreEditForReadingAndSavingAndManageForTheGateSetting()
    {
        var options = new AgentBuilderOptions();
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.DraftsRead));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.DraftsWrite));
        Assert.Equal(new[] { "manage" }, options.RequiredActions(AgentBuilderRoutes.DraftsSettings));
    }

    /// <summary>A stand-in for an interface: every method call goes to the handler (name, arguments) and its result is returned.</summary>
    private class StubProxy : System.Reflection.DispatchProxy
    {
        private Func<string, object?[], object?> _handler = (n, _) => throw new NotSupportedException(n);

        public static T Create<T>(Func<string, object?[], object?> handler) where T : class
        {
            var proxy = Create<T, StubProxy>();
            ((StubProxy)(object)proxy)._handler = handler;
            return proxy;
        }

        protected override object? Invoke(System.Reflection.MethodInfo? targetMethod, object?[]? args) => _handler(targetMethod!.Name, args ?? Array.Empty<object?>());
    }

    private sealed class FakeMapper : IAgentOutputMapper
    {
        public string? SuggestedFor { get; private set; }
        public Task<AgentMapResult> BuildAsync(AgentMapRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentMapWriteResult> WriteAsync(AgentMapRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentMappingSuggestion> SuggestAsync(string formId, JsonElement outputSchema, CancellationToken cancellationToken = default)
        {
            SuggestedFor = formId;
            return Task.FromResult(new AgentMappingSuggestion(Array.Empty<AgentMappingEntry>(), new[] { "a" }, Array.Empty<AgentFormControlInfo>()));
        }
        public Task<IReadOnlyList<AgentMappingIssue>> ValidateAsync(AgentNodeSettings settings, JsonElement outputSchema, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<AgentMappingIssue>>(new[] { new AgentMappingIssue("error", "unmapped_required_field", "form.mapping", "x") });
    }
}
