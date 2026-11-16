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
        ("publish", new[] { "view" }, c => c.Publish(Guid.NewGuid().ToString(), null, default)),
        ("rollback", new[] { "view" }, c => c.Rollback("ftl-qualify", new(1), default)),
        ("test run", new[] { "create" }, c => c.StartTestRun(
            new(AgentSlug: "ftl-qualify", VersionId: null,
                Source: new("sample_files", new() { "agent-test/2026/11/14/" + new string('a', 32) + "_rfq.eml" }, null, null),
                Overrides: null, Fields: null), default)),
        ("test files", new[] { "create" }, c => c.UploadTestFiles(new(), default)),
        ("mapping suggest", new[] { "edit" }, c => c.MappingSuggest(new("form1", "ftl-qualify", null), default)),
        ("mapping validate", new[] { "edit" }, c => c.MappingValidate(new(new AgentNodeSettings { AgentSlug = "ftl-qualify" }), default)),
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
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderRoutes.Publish));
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
    public async Task ATicketReadonlyTestRun_IsNotImplementedHere()
    {
        var result = await Controller(new RecordingClient(), new FakeAuthorizer(true)).StartTestRun(
            new("ftl-qualify", null, new("ticket_readonly", null, "wf", "inst"), null, null), default);
        Assert.Equal(501, StatusOf(result));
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
        var result = await Controller(client, new FakeAuthorizer(false, "view")).Publish(Guid.NewGuid().ToString(), null, default);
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
