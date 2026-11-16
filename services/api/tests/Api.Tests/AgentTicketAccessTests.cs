using SaaSApp.Api.AgentBuilder;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>P2-I review fix: reading or re-running a ticket's agent runs needs access to the ticket's workflow, not only the Agent Builder action.</summary>
public class AgentTicketAccessTests
{
    private sealed class Security(Func<Guid, Guid, bool> can) : IWorkflowSecurityService
    {
        public Task EnsureDefaultWorkflowSecurityAsync(Guid workflowId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SetWorkflowSecurityAsync(Guid workflowId, string[]? coordinators, string[]? superusers, List<SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow.WorkflowBlockDto> blocks, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task SetWorkflowUsersByDomainAsync(Guid workflowId, string[] domains, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<bool> UserSeesAllWorkflowsAsync(Guid userId, CancellationToken cancellationToken = default) => Task.FromResult(false);
        public Task<bool> CanAccessWorkflowAsync(Guid workflowId, Guid userId, CancellationToken cancellationToken = default) => Task.FromResult(can(workflowId, userId));
        public Task EnsureUserWorkflowAccessAsync(Guid workflowId, Guid userId, Guid grantedByUserId, CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<IReadOnlySet<Guid>> GetAccessibleWorkflowIdsAsync(Guid userId, CancellationToken cancellationToken = default) => Task.FromResult<IReadOnlySet<Guid>>(new HashSet<Guid>());
    }

    private static IWorkflowSecurityService Stub(Func<Guid, Guid, bool> can) => new Security(can);

    [Fact]
    public async Task A_user_granted_the_workflow_may_open_it()
    {
        var wf = Guid.NewGuid();
        var user = Guid.NewGuid();
        Assert.True(await AgentTicketAccess.CanOpenAsync(Stub((w, u) => w == wf && u == user), user, wf, default));
    }

    [Fact]
    public async Task A_user_without_the_workflow_is_refused_even_with_every_agent_action()
    {
        Assert.False(await AgentTicketAccess.CanOpenAsync(Stub((_, _) => false), Guid.NewGuid(), Guid.NewGuid(), default));
    }

    [Fact]
    public async Task No_signed_in_user_is_refused_without_asking_security()
    {
        var asked = false;
        Assert.False(await AgentTicketAccess.CanOpenAsync(Stub((_, _) => asked = true), null, Guid.NewGuid(), default));
        Assert.False(asked);
    }
}
