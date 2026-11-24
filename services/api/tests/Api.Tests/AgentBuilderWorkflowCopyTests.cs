using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Edit scope: the routes for an agent's own copy per workflow. Gates (flag, edit action, Tenant Admin for promote), the body sent to the agents, the camelCase answer.</summary>
public sealed class AgentBuilderWorkflowCopyTests
{
    private const string Workflow = "33333333-3333-4333-8333-333333333333";
    private const string CopyJson =
        "{\"created\":true,\"copy_slug\":\"demo--33333333\",\"copy_name\":\"Demo (this workflow)\",\"base_slug\":\"demo\",\"base_name\":\"Demo\"," +
        "\"workflow_id\":\"33333333-3333-4333-8333-333333333333\",\"state\":\"active\",\"based_on_version\":3,\"shared_live_version\":4,\"copy_live_version\":1," +
        "\"update_available\":true,\"created_by\":\"someone\",\"created_at\":\"2026-11-23T10:00:00+00:00\"}";

    private static RecordingClient ClientAnswering(string body) => new() { Respond = _ => new AgentBuilderReply(200, body) };

    [Fact]
    public async Task Create_sends_the_workflow_to_the_agents_and_maps_the_answer_without_internal_fields()
    {
        var client = ClientAnswering(CopyJson);
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));

        var result = await controller.WorkflowCopyCreate("demo", new AgentBuilderController.WorkflowCopyRequest(Workflow), default);

        Assert.Equal(200, StatusOf(result));
        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Post, call.Method);
        Assert.Equal("agents/demo/workflow-copies", call.Path);
        Assert.Contains(Workflow, call.Body);
        var json = JsonSerializer.Serialize(Assert.IsType<ObjectResult>(result).Value);
        Assert.Contains("\"copySlug\":\"demo--33333333\"", json);
        Assert.Contains("\"updateAvailable\":true", json);
        Assert.DoesNotContain("created_by", json);
        Assert.DoesNotContain("createdBy", json);
    }

    [Fact]
    public async Task Create_refuses_a_missing_or_malformed_workflow_without_calling_the_agents()
    {
        var client = ClientAnswering(CopyJson);
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(400, StatusOf(await controller.WorkflowCopyCreate("demo", new AgentBuilderController.WorkflowCopyRequest("not-a-guid"), default)));
        Assert.Equal(400, StatusOf(await controller.WorkflowCopyCreate("demo", null, default)));
        Assert.Equal(404, StatusOf(await controller.WorkflowCopyCreate("Bad Slug!", new AgentBuilderController.WorkflowCopyRequest(Workflow), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task Making_a_copy_needs_the_edit_action_and_the_flag()
    {
        var client = ClientAnswering(CopyJson);
        var viewOnly = Controller(client, new FakeAuthorizer(false, "view"));
        Assert.Equal(403, StatusOf(await viewOnly.WorkflowCopyCreate("demo", new AgentBuilderController.WorkflowCopyRequest(Workflow), default)));
        Assert.Equal(403, StatusOf(await viewOnly.WorkflowCopies("demo", null, default)));

        var off = Controller(client, new FakeAuthorizer(true), Opts(enabled: false));
        Assert.Equal(404, StatusOf(await off.WorkflowCopyCreate("demo", new AgentBuilderController.WorkflowCopyRequest(Workflow), default)));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task List_for_one_workflow_asks_the_agents_for_that_workflow()
    {
        var client = ClientAnswering("{\"agent\":\"demo\",\"copies\":[" + CopyJson + "]}");
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));

        var result = await controller.WorkflowCopies("demo", Workflow, default);

        Assert.Equal(200, StatusOf(result));
        Assert.Equal("agents/demo/workflow-copies?workflow_id=" + Workflow, Assert.Single(client.Calls).Path);
        Assert.Contains("\"copySlug\"", JsonSerializer.Serialize(Assert.IsType<ObjectResult>(result).Value));
        Assert.Equal(400, StatusOf(await controller.WorkflowCopies("demo", "nope", default)));
    }

    [Fact]
    public async Task Promote_is_for_a_tenant_admin_or_staff_only()
    {
        var client = ClientAnswering(CopyJson);

        var normal = Controller(client, new FakeAuthorizer(false, "view", "edit", "manage"));
        Assert.Equal(403, StatusOf(await normal.WorkflowCopyPromote("demo--33333333", new AgentBuilderController.PromoteCopyRequest("ok"), default)));
        Assert.Empty(client.Calls);

        var admin = Controller(client, FakeAuthorizer.AsTenantAdmin("edit"));
        Assert.Equal(200, StatusOf(await admin.WorkflowCopyPromote("demo--33333333", new AgentBuilderController.PromoteCopyRequest("ok"), default)));
        var staff = Controller(client, new FakeAuthorizer(true));
        Assert.Equal(200, StatusOf(await staff.WorkflowCopyPromote("demo--33333333", null, default)));
        Assert.Equal(2, client.Calls.Count);
        Assert.All(client.Calls, c => Assert.Equal("workflow-copies/demo--33333333/promote", c.Path));
    }

    [Fact]
    public async Task Update_clone_and_archive_pass_through_with_the_edit_action()
    {
        var client = ClientAnswering(CopyJson);
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(200, StatusOf(await controller.WorkflowCopyUpdate("demo--33333333", default)));
        Assert.Equal(200, StatusOf(await controller.WorkflowCopyClone("demo--33333333", new AgentBuilderController.WorkflowCopyRequest(Workflow), default)));
        Assert.Equal(200, StatusOf(await controller.WorkflowCopyArchive("demo--33333333", default)));
        Assert.Equal(
            new[] { "workflow-copies/demo--33333333/update-from-shared", "workflow-copies/demo--33333333/clone", "workflow-copies/demo--33333333/archive" },
            client.Calls.Select(c => c.Path).ToArray());
    }

    [Fact]
    public async Task A_refusal_from_the_agents_reaches_the_browser_with_its_status()
    {
        var client = new RecordingClient { Respond = _ => new AgentBuilderReply(409, "{\"detail\":{\"error\":\"conflict\",\"detail\":\"This copy was archived.\"}}") };
        var controller = Controller(client, new FakeAuthorizer(false, "edit"));
        Assert.Equal(409, StatusOf(await controller.WorkflowCopyUpdate("demo--33333333", default)));
    }
}
