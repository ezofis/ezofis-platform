using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>P4-10 run panel: a test run on a ticket (inputs resolved like the node, nothing written), typed messages, run history, test sets.</summary>
public class AgentBuilderRunPanelTests
{
    private static readonly Guid Workflow = Guid.NewGuid();
    private static readonly Guid Instance = Guid.NewGuid();

    private sealed class Security(bool allowed) : IWorkflowSecurityService
    {
        public Task EnsureDefaultWorkflowSecurityAsync(Guid workflowId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SetWorkflowSecurityAsync(Guid workflowId, string[]? coordinators, string[]? superusers, List<SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow.WorkflowBlockDto> blocks, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SetWorkflowUsersByDomainAsync(Guid workflowId, string[] domains, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<bool> UserSeesAllWorkflowsAsync(Guid userId, CancellationToken cancellationToken = default) => Task.FromResult(false);
        public Task<bool> CanAccessWorkflowAsync(Guid workflowId, Guid userId, CancellationToken cancellationToken = default) => Task.FromResult(allowed && workflowId == Workflow);
        public Task EnsureUserWorkflowAccessAsync(Guid workflowId, Guid userId, Guid grantedByUserId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<IReadOnlySet<Guid>> GetAccessibleWorkflowIdsAsync(Guid userId, CancellationToken cancellationToken = default) => Task.FromResult<IReadOnlySet<Guid>>(new HashSet<Guid>());
    }

    private sealed class Engine(string? inputsJson, string? failure = null) : IAgentStepService
    {
        public AgentNodeSettings? SeenOverride { get; private set; }
        public string? SeenActivity { get; private set; }

        public Task ExecuteAsync(AgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentRerunResult> RerunAsync(AgentRerunRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<IReadOnlyList<AgentInstanceRun>> ListInstanceRunsAsync(Guid workflowId, Guid instanceId, string? activityId, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<JsonElement?> BuildTestInputsAsync(Guid tenantId, Guid workflowId, Guid instanceId, string activityId, AgentNodeSettings? settingsOverride, CancellationToken cancellationToken = default)
        {
            SeenOverride = settingsOverride;
            SeenActivity = activityId;
            if (failure != null)
                throw new InvalidOperationException(failure);
            return Task.FromResult<JsonElement?>(inputsJson == null ? null : JsonDocument.Parse(inputsJson).RootElement.Clone());
        }
    }

    private static IServiceProvider Services(Engine engine, bool allowed = true) =>
        new ServiceCollection().AddSingleton<IAgentStepService>(engine).AddSingleton<IWorkflowSecurityService>(new Security(allowed)).BuildServiceProvider();

    private static RecordingClient AcceptingClient() => new()
    {
        Respond = path => path == "agent-runs"
            ? new AgentBuilderReply(202, "{\"run_id\":\"r1\",\"status\":\"running\",\"mode\":\"async\"}")
            : new AgentBuilderReply(200, "{\"versions\":[{\"id\":\"v1\",\"number\":2,\"state\":\"published\"}]}"),
    };

    private static AgentBuilderController.TestRunRequest TicketRequest(string? activity = "node1", AgentNodeSettings? node = null) =>
        new("ftl-qualify", null, new("ticket_readonly", null, Workflow.ToString(), Instance.ToString(), activity), null, null, null, node);

    [Fact]
    public async Task TicketTestRun_SendsTheInputsTheNodeWouldSend_AsATestRun_AndWritesNothing()
    {
        var engine = new Engine("{\"files\":[{\"name\":\"a.pdf\",\"blob_path\":\"x/a.pdf\"}],\"subject\":\"Hello\"}");
        var client = AcceptingClient();
        var node = new AgentNodeSettings { AgentSlug = "ftl-qualify" };
        var result = await Controller(client, new FakeAuthorizer(true), services: Services(engine)).StartTestRun(TicketRequest(node: node), default);

        Assert.Equal(200, StatusOf(result));
        Assert.Equal("node1", engine.SeenActivity);
        Assert.Same(node, engine.SeenOverride);
        var run = client.Calls.Single(c => c.Path == "agent-runs");
        using var body = JsonDocument.Parse(run.Body!);
        Assert.Equal("test", body.RootElement.GetProperty("source").GetProperty("kind").GetString());
        Assert.Equal("Hello", body.RootElement.GetProperty("inputs").GetProperty("subject").GetString());
        Assert.Equal("x/a.pdf", body.RootElement.GetProperty("inputs").GetProperty("files")[0].GetProperty("blob_path").GetString());
        // A test run is never tied to the ticket in the agents' run record: no instance, workflow or node id travels with it.
        Assert.False(body.RootElement.TryGetProperty("instance_id", out _));
        Assert.False(body.RootElement.TryGetProperty("workflow_id", out _));
        Assert.Contains("\"writesToTicket\":false", JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(result).Value));
    }

    [Fact]
    public async Task TicketTestRun_RefusesACallerWhoCannotOpenTheWorkflow_AndBadReferences()
    {
        var engine = new Engine("{}");
        var client = AcceptingClient();
        Assert.Equal(403, StatusOf(await Controller(client, new FakeAuthorizer(true), services: Services(engine, allowed: false)).StartTestRun(TicketRequest(), default)));
        Assert.Equal(400, StatusOf(await Controller(client, new FakeAuthorizer(true), services: Services(engine)).StartTestRun(TicketRequest(activity: null), default)));
        var notGuid = new AgentBuilderController.TestRunRequest("ftl-qualify", null, new("ticket_readonly", null, "wf", "inst", "node1"), null, null);
        Assert.Equal(400, StatusOf(await Controller(client, new FakeAuthorizer(true), services: Services(engine)).StartTestRun(notGuid, default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task TicketTestRun_UnknownTicketIs404_AndAnInputProblemIs422WithItsReason()
    {
        var client = AcceptingClient();
        Assert.Equal(404, StatusOf(await Controller(client, new FakeAuthorizer(true), services: Services(new Engine(null))).StartTestRun(TicketRequest(), default)));
        var bad = await Controller(client, new FakeAuthorizer(true), services: Services(new Engine("{}", failure: "the upstream agent step 'a' has no stored run for input 'x'."))).StartTestRun(TicketRequest(), default);
        Assert.Equal(422, StatusOf(bad));
        Assert.Contains("upstream agent step", JsonSerializer.Serialize(Assert.IsType<ObjectResult>(bad).Value));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task TypedMessage_RunsWithoutFiles_AndFilesAreStillRequiredWhenThereIsNoMessage()
    {
        var client = AcceptingClient();
        var withMessage = await Controller(client, new FakeAuthorizer(true)).StartTestRun(
            new("ftl-qualify", null, new("message", null, null, null), null, null, "  Please quote 3 pallets  "), default);
        Assert.Equal(200, StatusOf(withMessage));
        using (var body = JsonDocument.Parse(client.Calls.Single(c => c.Path == "agent-runs").Body!))
        {
            Assert.Equal("Please quote 3 pallets", body.RootElement.GetProperty("inputs").GetProperty("message").GetString());
            Assert.Equal(0, body.RootElement.GetProperty("inputs").GetProperty("files").GetArrayLength());
        }

        var empty = Controller(new RecordingClient(), new FakeAuthorizer(true));
        Assert.Equal(400, StatusOf(await empty.StartTestRun(new("ftl-qualify", null, new("message", null, null, null), null, null, "   "), default)));
        Assert.Equal(400, StatusOf(await empty.StartTestRun(new("ftl-qualify", null, new("sample_files", null, null, null), null, null), default)));
        Assert.Equal(400, StatusOf(await empty.StartTestRun(new("ftl-qualify", null, new("message", null, null, null), null, null, new string('x', 20_001)), default)));
    }

    [Fact]
    public async Task RunHistory_ListsAnyStatus_AndOnlyAnAdminSeesWho()
    {
        const string rows = "{\"runs\":[{\"id\":\"r1\",\"status\":\"succeeded\",\"outcome\":\"qualify\",\"started_at\":\"2026-11-22T10:00:00Z\",\"finished_at\":\"2026-11-22T10:01:00Z\",\"agent_version\":3,\"actor\":\"22222222-2222-4222-8222-222222222222\",\"source_kind\":\"test\",\"instance_id\":null},"
            + "{\"id\":\"r2\",\"status\":\"failed\",\"outcome\":null,\"started_at\":\"2026-11-22T09:00:00Z\",\"agent_version\":3,\"actor\":\"someone-else\",\"source_kind\":\"workflow\",\"instance_id\":\"i1\"}]}";
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, rows) };

        var user = Assert.IsType<OkObjectResult>(await Controller(client, new FakeAuthorizer(false, "view")).RunHistory("ftl-qualify", 500, default));
        var userJson = JsonSerializer.Serialize(user.Value);
        Assert.Contains("agent-runs?agent=ftl-qualify&limit=50", client.Calls.Single().Path);
        Assert.Contains("\"isTest\":true", userJson);
        Assert.Contains("\"onTicket\":true", userJson);
        Assert.Contains("\"mine\":true", userJson);
        Assert.Contains("\"mine\":false", userJson);
        Assert.DoesNotContain("actor", userJson);
        Assert.DoesNotContain("someone-else", userJson);

        var admin = Assert.IsType<OkObjectResult>(await Controller(client, FakeAuthorizer.AsTenantAdmin("view")).RunHistory("ftl-qualify", null, default));
        Assert.Contains("someone-else", JsonSerializer.Serialize(admin.Value));
        Assert.Equal(404, StatusOf(await Controller(client, new FakeAuthorizer(true)).RunHistory("Bad Slug!", null, default)));
    }

    [Fact]
    public async Task TestSets_ArePassedThroughToTheAgents()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(200, "{\"test_sets\":[]}") };
        var c = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(200, StatusOf(await c.TestSets("ftl-qualify", default)));
        Assert.Equal(200, StatusOf(await c.SaveTestCase("ftl-qualify", JsonDocument.Parse("{\"name\":\"c\",\"inputs\":{\"message\":\"x\"}}").RootElement, default)));
        Assert.Equal("agents/ftl-qualify/test-sets", client.Calls[0].Path);
        Assert.Equal("agents/ftl-qualify/test-cases", client.Calls[1].Path);
        Assert.Equal(HttpMethod.Post, client.Calls[1].Method);
        Assert.Equal(400, StatusOf(await c.SaveTestCase("ftl-qualify", JsonDocument.Parse("[]").RootElement, default)));
    }
}
