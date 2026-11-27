using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// <see cref="IAgentApResultWriter"/> over the AP agent's own code (<see cref="IWorkflowApAgentMoveNextService"/>): the result row
/// (<c>SaveAgentValidationAsync</c>, the same call the FTL pipeline uses) and the document filing (<c>SyncDocumentFromAgentResponseAsync</c>,
/// the same call the AP agent makes when it finishes), so a generic node does exactly what the AP agent does.
/// </summary>
public sealed class AgentApResultWriter : IAgentApResultWriter
{
    private readonly IWorkflowApAgentMoveNextService _ap;
    private readonly IDynamicTableRepository _attachments;

    public AgentApResultWriter(IWorkflowApAgentMoveNextService ap, IDynamicTableRepository attachments)
    {
        _ap = ap;
        _attachments = attachments;
    }

    public Task SaveAsync(AgentApResultRow row, CancellationToken cancellationToken = default) =>
        _ap.SaveAgentValidationAsync(
            row.WorkflowId,
            row.InstanceId,
            row.Step,
            row.UserId,
            Payload(row, row.RepositoryId, repositoryItemId: null),
            legacyTransactionId: null,
            cancellationToken);

    public async Task<bool> FileDocumentAsync(AgentApResultRow row, CancellationToken cancellationToken = default)
    {
        var rows = await _attachments.GetAttachmentsAsync(row.WorkflowId, row.InstanceId, cancellationToken);
        var document = PickDocument(rows, row.RepositoryId);
        if (document == null)
            return false;

        await _ap.SyncDocumentFromAgentResponseAsync(
            row.WorkflowId,
            row.InstanceId,
            row.TenantId,
            row.UserId,
            Payload(row, document.RepositoryId, document.ItemId),
            cancellationToken);
        return true;
    }

    /// <summary>The ticket's first attachment archived in a repository (the start document), from the workflow's repository when one is given.</summary>
    internal static WorkflowAttachmentRowDto? PickDocument(IEnumerable<WorkflowAttachmentRowDto> rows, Guid? repositoryId)
    {
        var archived = rows
            .Where(r => r.RepositoryId is { } repo && repo != Guid.Empty && r.ItemId is { } item && item != Guid.Empty)
            .OrderBy(r => r.CreatedAtUtc)
            .ThenBy(r => r.Id)
            .ToList();
        return (repositoryId is { } wanted ? archived.FirstOrDefault(r => r.RepositoryId == wanted) : null) ?? archived.FirstOrDefault();
    }

    private static MoveToNextStepApAgentPayload Payload(AgentApResultRow row, Guid? repositoryId, Guid? repositoryItemId) =>
        new(
            TransactionId: null,
            InstanceId: row.InstanceId,
            AiAgentResponseJson: row.ResponseJson,
            AiAgentHtml: null,
            RepositoryItemId: repositoryItemId,
            RepositoryId: repositoryId,
            FormId: row.FormId,
            FormEntryId: row.FormEntryId);
}
