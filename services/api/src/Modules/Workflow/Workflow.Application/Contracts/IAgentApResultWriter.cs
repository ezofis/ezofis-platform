using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Saves a generic agent node's answer as the ticket's AP result row (<c>workflow.agent_data_validation_&lt;wf&gt;</c>), the row the AP
/// screens read: Decision Details, AP Dashboard, request list columns, Agent Activity. Used only when the node's
/// <see cref="AgentNodeSettings.ApResult"/> is enabled. The implementation reuses the AP agent's own writer, so the row is identical in shape.
/// </summary>
public interface IAgentApResultWriter
{
    Task SaveAsync(AgentApResultRow row, CancellationToken cancellationToken = default);

    /// <summary>
    /// <see cref="AgentNodeApResult.FileDocument"/>: files the ticket's document with the answer, as the AP agent does (repository metadata,
    /// fill-only, then the folder structure). The document is the ticket's first attachment archived in a repository, preferring
    /// <see cref="AgentApResultRow.RepositoryId"/>. False when the ticket has no such document (nothing is done).
    /// </summary>
    Task<bool> FileDocumentAsync(AgentApResultRow row, CancellationToken cancellationToken = default);
}

/// <param name="Step">The agent node's step; its stage type is stored as the row's type (as the AP and FTL pipelines do).</param>
/// <param name="ResponseJson">The AP-shaped answer (AIAGENTResponse) as JSON text.</param>
/// <param name="RepositoryId">The workflow's repository, when it has one.</param>
public sealed record AgentApResultRow(
    Guid WorkflowId,
    Guid InstanceId,
    WorkflowStep Step,
    Guid UserId,
    string ResponseJson,
    Guid? RepositoryId,
    string? FormId,
    Guid? FormEntryId,
    Guid TenantId = default);
