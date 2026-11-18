using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>
/// A request's attachment opens for the people on the request even when the repository has no
/// folder security policy (private by default), but only that request's files, and only for users
/// who can open the request's workflow.
/// </summary>
public class WorkflowAttachmentFileAccessTests
{
    private static readonly Guid Workflow = Guid.NewGuid();
    private static readonly Guid Instance = Guid.NewGuid();
    private static readonly Guid Repository = Guid.NewGuid();
    private static readonly Guid Item = Guid.NewGuid();
    private static readonly Guid User = Guid.NewGuid();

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

    private static IWorkflowSecurityService Granted() => new Security((w, u) => w == Workflow && u == User);

    private static WorkflowAttachmentRowDto Row(Guid instanceId, Guid? itemId, Guid? repositoryId) =>
        new(Guid.NewGuid(), instanceId, "circular.pdf", "archive/circular.pdf", 10, "application/pdf",
            DateTime.UtcNow, Guid.NewGuid(), null, null, repositoryId, itemId, null);

    private static Func<CancellationToken, Task<IReadOnlyList<WorkflowAttachmentRowDto>>> Rows(params WorkflowAttachmentRowDto[] rows) =>
        _ => Task.FromResult<IReadOnlyList<WorkflowAttachmentRowDto>>(rows);

    private static Task<bool> Open(
        IWorkflowSecurityService security,
        Func<CancellationToken, Task<IReadOnlyList<WorkflowAttachmentRowDto>>> rows,
        Guid? user = null,
        Guid? item = null,
        Guid? repository = null) =>
        WorkflowAttachmentFileAccess.CanOpenAsync(
            security, rows, user ?? User, Workflow, Instance, repository ?? Repository, item ?? Item, default);

    [Fact]
    public async Task A_user_on_the_request_opens_its_attachment_without_folder_security()
    {
        Assert.True(await Open(Granted(), Rows(Row(Instance, Item, Repository))));
    }

    [Fact]
    public async Task An_older_attachment_row_without_a_repository_id_still_counts()
    {
        Assert.True(await Open(Granted(), Rows(Row(Instance, Item, null))));
    }

    [Fact]
    public async Task A_file_that_is_not_attached_to_the_request_is_refused()
    {
        // The request link cannot be used to open any other file in the repository.
        Assert.False(await Open(Granted(), Rows(Row(Instance, Guid.NewGuid(), Repository)), item: Item));
    }

    [Fact]
    public async Task A_file_attached_to_another_request_is_refused()
    {
        Assert.False(await Open(Granted(), Rows(Row(Guid.NewGuid(), Item, Repository))));
    }

    [Fact]
    public async Task The_same_item_id_in_another_repository_is_refused()
    {
        Assert.False(await Open(Granted(), Rows(Row(Instance, Item, Guid.NewGuid()))));
    }

    [Fact]
    public async Task A_user_who_cannot_open_the_workflow_is_refused_without_reading_attachments()
    {
        var read = false;
        var allowed = await Open(
            new Security((_, _) => false),
            _ => { read = true; return Task.FromResult<IReadOnlyList<WorkflowAttachmentRowDto>>([Row(Instance, Item, Repository)]); });
        Assert.False(allowed);
        Assert.False(read);
    }

    [Fact]
    public async Task No_signed_in_user_is_refused_without_asking_security()
    {
        var asked = false;
        var allowed = await WorkflowAttachmentFileAccess.CanOpenAsync(
            new Security((_, _) => asked = true), Rows(Row(Instance, Item, Repository)),
            userId: null, Workflow, Instance, Repository, Item, default);
        Assert.False(allowed);
        Assert.False(asked);
    }

    [Fact]
    public async Task Empty_ids_are_refused()
    {
        Assert.False(await WorkflowAttachmentFileAccess.CanOpenAsync(
            Granted(), Rows(Row(Instance, Item, Repository)), User, Guid.Empty, Instance, Repository, Item, default));
        Assert.False(await WorkflowAttachmentFileAccess.CanOpenAsync(
            Granted(), Rows(Row(Instance, Item, Repository)), User, Workflow, Guid.Empty, Repository, Item, default));
    }
}
