using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

/// <summary>Deleting a workflow archives its own agent copies; best effort, only when Agent Builder is on for the tenant.</summary>
public sealed class AgentWorkflowCopyArchiverTests
{
    private static readonly Guid WorkflowId = Guid.Parse("44444444-4444-4444-8444-444444444444");

    private sealed class ThrowingClient : IAgentBuilderClient
    {
        public Task<AgentBuilderReply> SendAsync(AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("agents down");
    }

    private static AgentWorkflowCopyArchiver Make(IAgentBuilderClient client, AgentBuilderOptions? options = null) =>
        new(
            new HttpContextAccessor { HttpContext = new DefaultHttpContext { User = Principal() } },
            FakeAuthorizer.AsTenantAdmin("view", "edit"),
            client,
            Microsoft.Extensions.Options.Options.Create(options ?? Opts()),
            NullLogger<AgentWorkflowCopyArchiver>.Instance);

    [Fact]
    public async Task Archives_the_copies_of_the_deleted_workflow()
    {
        var client = new RecordingClient();
        await Make(client).ArchiveForWorkflowAsync(WorkflowId, default);

        var call = Assert.Single(client.Calls);
        Assert.Equal(HttpMethod.Post, call.Method);
        Assert.Equal("workflow-copies/archive-for-workflow", call.Path);
        Assert.Contains(WorkflowId.ToString("D"), call.Body);
        Assert.Equal(Tenant, call.Caller.TenantId);
        Assert.True(call.Caller.IsTenantAdmin);
    }

    [Fact]
    public async Task Does_nothing_when_agent_builder_is_off_for_the_tenant()
    {
        var client = new RecordingClient();
        await Make(client, Opts(enabled: false)).ArchiveForWorkflowAsync(WorkflowId, default);
        await Make(client, Opts(true, Guid.NewGuid().ToString())).ArchiveForWorkflowAsync(WorkflowId, default);
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task A_failure_never_stops_the_workflow_delete()
    {
        await Make(new ThrowingClient()).ArchiveForWorkflowAsync(WorkflowId, default);
    }
}
