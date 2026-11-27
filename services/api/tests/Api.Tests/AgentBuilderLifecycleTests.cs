using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Agents module slice A0: lifecycle routes, overview, templates, the menu flag and the publish action (contracts/agent-builder/lifecycle-api.md).</summary>
public class AgentBuilderLifecycleTests
{
    private static readonly string[] AllActions = { "view", "create", "edit", "delete", "approve", "export", "manage" };

    private static readonly (string Name, string[] Needs, Func<AgentBuilderController, Task<IActionResult>> Call)[] Endpoints =
    {
        ("overview", new[] { "view" }, c => c.AgentsOverview(null, null, default)),
        ("get one", new[] { "view" }, c => c.AgentGet("expense-check", default)),
        ("definition save", new[] { "edit" }, c => c.AgentDefinitionPut("expense-check", new(JsonDocument.Parse("\"agent: expense-check\"").RootElement, "yaml", "v1-0123456789abcdef", null), default)),
        ("create", new[] { "create" }, c => c.AgentCreate(new("Expense check", "Check claims", null), default)),
        ("import", new[] { "create" }, c => c.AgentImport(new(JsonDocument.Parse("\"agent: x\"").RootElement, "yaml"), false, default)),
        ("import check", new[] { "create" }, c => c.AgentImport(new(JsonDocument.Parse("\"agent: x\"").RootElement, "yaml"), true, default)),
        ("export", new[] { "export" }, c => c.AgentExport("expense-check", null, null, default)),
        ("update", new[] { "edit" }, c => c.AgentUpdate("expense-check", new("New name", null), default)),
        ("archive", new[] { "delete" }, c => c.AgentArchive("expense-check", null, default)),
        ("restore", new[] { "delete" }, c => c.AgentRestore("expense-check", default)),
        ("delete", new[] { "delete" }, c => c.AgentDelete("expense-check", default)),
        ("templates list", new[] { "view" }, c => c.TemplatesListGet(default)),
        ("template preview", new[] { "view" }, c => c.TemplateGet("message-triage", default)),
        ("template install", new[] { "create" }, c => c.TemplateInstall("message-triage", null, default)),
    };

    private static IEnumerable<string[]> Subsets()
    {
        for (var mask = 0; mask < 1 << AllActions.Length; mask++)
            yield return AllActions.Where((_, i) => (mask & (1 << i)) != 0).ToArray();
    }

    [Fact]
    public async Task EveryLifecycleEndpoint_IsAllowedExactlyWhenTheCallerHoldsTheActionItNeeds_ForEverySubsetOfActions()
    {
        foreach (var (name, needs, call) in Endpoints)
        {
            foreach (var held in Subsets())
            {
                var client = new RecordingClient();
                var status = StatusOf(await call(Controller(client, new FakeAuthorizer(false, held))));
                if (needs.All(held.Contains))
                    Assert.True(status is not (403 or 404 or 401), $"{name} with [{string.Join(",", held)}] gave {status}");
                else
                {
                    Assert.True(status == 403, $"{name} with [{string.Join(",", held)}] gave {status}, expected 403");
                    Assert.Empty(client.Calls); // a refusal never reaches the agents
                }
            }
        }
    }

    [Fact]
    public async Task Staff_PassesEveryLifecycleEndpoint_AndTheModuleIsOffWhenTheFlagIsOff()
    {
        foreach (var (name, _, call) in Endpoints)
        {
            Assert.True(StatusOf(await call(Controller(new RecordingClient(), new FakeAuthorizer(true)))) is not (403 or 404 or 401), name);
            Assert.Equal(404, StatusOf(await call(Controller(new RecordingClient(), new FakeAuthorizer(true), Opts(enabled: false)))));
        }
    }

    [Fact]
    public async Task TheLifecycleRouteTable_HasTheContractDefaults_AndPublishNeedsEdit()
    {
        var options = new AgentBuilderOptions();
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsOverview));
        Assert.Equal(new[] { "create" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsCreate));
        Assert.Equal(new[] { "create" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsImport));
        Assert.Equal(new[] { "export" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsExport));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsUpdate));
        Assert.Equal(new[] { "delete" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsArchive));
        Assert.Equal(new[] { "delete" }, options.RequiredActions(AgentBuilderLifecycleRoutes.AgentsDelete));
        Assert.Equal(new[] { "view" }, options.RequiredActions(AgentBuilderLifecycleRoutes.TemplatesList));
        Assert.Equal(new[] { "create" }, options.RequiredActions(AgentBuilderLifecycleRoutes.TemplatesInstall));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.Publish));
        Assert.Equal(new[] { "edit" }, options.RequiredActions(AgentBuilderRoutes.Rollback));
        // every key of the lifecycle table is bound, so none of them falls back to "manage" by accident
        foreach (var key in AgentBuilderLifecycleRoutes.DefaultActions.Keys)
            Assert.True(options.RouteActions.ContainsKey(key), key);
        // a view-only caller can no longer publish; an editor can
        var id = Guid.NewGuid().ToString();
        Assert.Equal(403, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view")).Publish(id, null, default)));
        Assert.NotEqual(403, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view", "edit")).Publish(id, null, default)));
    }

    [Fact]
    public async Task Status_ShowsTheAgentsModuleOnlyToACallerWhoCanView_WhenTheFlagAndAllowListAllow()
    {
        var viewer = JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(await Controller(new RecordingClient(), new FakeAuthorizer(false, "view"), Opts(true, Tenant.ToString())).Status(default)).Value);
        Assert.Contains("\"agentsModule\":true", viewer);
        var nobody = JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(await Controller(new RecordingClient(), new FakeAuthorizer(false, "create"), Opts(true, Tenant.ToString())).Status(default)).Value);
        Assert.Contains("\"agentsModule\":false", nobody);
        foreach (var options in new[] { Opts(enabled: false), Opts(true, Guid.NewGuid().ToString()) })
        {
            var off = JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(await Controller(new RecordingClient(), new FakeAuthorizer(true), options).Status(default)).Value);
            Assert.Contains("\"agentsModule\":false", off);
        }
    }

    // ---------------------------------------------------------------- what is sent to the agents service

    [Fact]
    public async Task Overview_AsksForTheFilterAndTheSearch_AndRefusesAnUnknownFilter()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "view"));
        Assert.Equal(200, StatusOf(await controller.AgentsOverview("Needs_Attention", " tri age ", default)));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Get, call.Method);
        Assert.Equal("agent-overview?filter=needs_attention&q=tri%20age", call.Path);
        Assert.Equal(422, StatusOf(await controller.AgentsOverview("everything", null, default)));
        Assert.Single(client.Calls);
        await controller.AgentsOverview(null, new string('x', 500), default);
        Assert.Equal("agent-overview?filter=all&q=" + new string('x', 100), client.Calls.Last().Path);
    }

    [Fact]
    public async Task Create_SendsOnlyNamePurposeAndAccepts_AndTheCallerIsNeverTrustedForAnIdentity()
    {
        var client = new RecordingClient();
        var result = await Controller(client, new FakeAuthorizer(false, "create")).AgentCreate(new("Expense check", null, new() { "documents", "text" }), default);
        Assert.Equal(200, StatusOf(result));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Post, call.Method);
        Assert.Equal("agents", call.Path);
        using var body = JsonDocument.Parse(call.Body!);
        Assert.Equal("Expense check", body.RootElement.GetProperty("name").GetString());
        Assert.Equal("", body.RootElement.GetProperty("purpose").GetString());
        Assert.Equal(2, body.RootElement.GetProperty("accepts").GetArrayLength());
        Assert.Equal(UserId.ToString("D"), call.Caller.UserId);
        Assert.Equal(400, StatusOf(await Controller(new RecordingClient(), new FakeAuthorizer(true)).AgentCreate(null, default)));
    }

    [Fact]
    public async Task Import_CheckAndCreateGoToTheirOwnRoutes_AndNeedADefinition()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "create"));
        var definition = JsonDocument.Parse("\"agent: leave-check\"").RootElement;
        await controller.AgentImport(new(definition, "YAML"), true, default);
        await controller.AgentImport(new(definition, null), false, default);
        Assert.Equal("agent-import?check=true", client.Calls[0].Path);
        Assert.Equal("agent-import", client.Calls[1].Path);
        using var first = JsonDocument.Parse(client.Calls[0].Body!);
        Assert.Equal("yaml", first.RootElement.GetProperty("format").GetString());
        Assert.Equal("agent: leave-check", first.RootElement.GetProperty("definition").GetString());
        using var second = JsonDocument.Parse(client.Calls[1].Body!);
        Assert.False(second.RootElement.TryGetProperty("format", out _));
        Assert.Equal(400, StatusOf(await controller.AgentImport(new(null, null), false, default)));
        Assert.Equal(400, StatusOf(await controller.AgentImport(null, false, default)));
        Assert.Equal(2, client.Calls.Count);
    }

    [Fact]
    public async Task Export_ChecksTheFormatAndVersion_AndTheSlug()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "export"));
        Assert.Equal(200, StatusOf(await controller.AgentExport("expense-check", 3, "JSON", default)));
        Assert.Equal("agents/expense-check/definition?format=json&version=3", client.Calls[0].Path);
        Assert.Equal(200, StatusOf(await controller.AgentExport("expense-check", null, null, default)));
        Assert.Equal("agents/expense-check/definition?format=yaml", client.Calls[1].Path);
        Assert.Equal(422, StatusOf(await controller.AgentExport("expense-check", null, "xml", default)));
        Assert.Equal(422, StatusOf(await controller.AgentExport("expense-check", 0, "yaml", default)));
        Assert.Equal(404, StatusOf(await controller.AgentExport("../etc", null, null, default)));
        Assert.Equal(2, client.Calls.Count);
    }

    [Fact]
    public async Task Update_SendsOnlyTheFieldsGiven_WithPatch()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        await controller.AgentUpdate("expense-check", new(null, "A new purpose"), default);
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Patch, call.Method);
        Assert.Equal("agents/expense-check", call.Path);
        Assert.Equal("{\"purpose\":\"A new purpose\"}", call.Body);
        Assert.Equal(400, StatusOf(await controller.AgentUpdate("expense-check", null, default)));
        Assert.Equal(404, StatusOf(await controller.AgentUpdate("Bad Slug", new("x", null), default)));
    }

    // ---------------------------------------------------------------- archive and delete: workflows that use the agent

    private static IServiceProvider NoWorkflows() => new ServiceCollection().BuildServiceProvider();

    [Fact]
    public async Task ArchiveAndDelete_GoToTheAgentsService_WithTheRightMethods_WhenNoWorkflowUsesTheAgent()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "delete"), services: NoWorkflows());
        Assert.Equal(200, StatusOf(await controller.AgentArchive("expense-check", null, default)));
        Assert.Equal(200, StatusOf(await controller.AgentRestore("expense-check", default)));
        Assert.Equal(200, StatusOf(await controller.AgentDelete("expense-check", default)));
        Assert.Equal(
            new[] { ("POST", "agents/expense-check/archive"), ("POST", "agents/expense-check/restore"), ("DELETE", "agents/expense-check") },
            client.Calls.Select(c => (c.Method.Method, c.Path)).ToArray());
    }

    [Fact]
    public async Task TheAgentsServiceRefusals_PassThroughWithTheirCodes()
    {
        var client = new RecordingClient
        {
            Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"has_history\",\"detail\":\"Archive it instead.\"}}"),
        };
        var result = await Controller(client, new FakeAuthorizer(false, "delete"), services: NoWorkflows()).AgentDelete("expense-check", default);
        var content = Assert.IsType<ContentResult>(result);
        Assert.Equal(409, content.StatusCode);
        using var doc = JsonDocument.Parse(content.Content!);
        Assert.Equal("has_history", doc.RootElement.GetProperty("error").GetString());
    }

    // ---------------------------------------------------------------- templates

    [Fact]
    public async Task Templates_ListPreviewAndInstall_UseTheirRoutes()
    {
        var client = new RecordingClient();
        var controller = Controller(client, new FakeAuthorizer(false, "view", "create"));
        await controller.TemplatesListGet(default);
        await controller.TemplateGet("message-triage", default);
        await controller.TemplateInstall("message-triage", new("Support triage", " "), default);
        await controller.TemplateInstall("message-triage", null, default);
        Assert.Equal(new[] { "templates", "templates/message-triage", "templates/message-triage/install", "templates/message-triage/install" }, client.Calls.Select(c => c.Path).ToArray());
        Assert.Equal("{\"name\":\"Support triage\"}", client.Calls[2].Body);
        Assert.Equal("{}", client.Calls[3].Body);
        Assert.Equal(404, StatusOf(await controller.TemplateGet("../x", default)));
        Assert.Equal(404, StatusOf(await controller.TemplateInstall("Not A Slug", null, default)));
    }
}
