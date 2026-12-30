using MediatR;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow;

/// <summary>Start a workflow instance (create and begin execution).</summary>
public record StartWorkflowCommand(
    Guid WorkflowId,
    string? Context = null,
    string? EnvType = null,
    StartWorkflowAttachmentPayload? Attachment = null,
    /// <summary>
    /// Opt-in to enqueue the AP Agent Hangfire job after start.
    /// Controllers set this when the workflow has a dedicated AP_AGENT step and a file is attached
    /// (multipart file, staged fileIds, or raise-ticket itemId). Ignored when false.
    /// </summary>
    bool TriggerApAgentPythonJob = false,
    IReadOnlyList<string>? Skills = null,
    IReadOnlyDictionary<string, string>? FormDataFields = null,
    string? FormLineItemsJson = null,
    IReadOnlyList<StartWorkflowStagedFileRef>? StagedFiles = null,
    /// <summary>More files stored next to <see cref="Attachment"/>, such as the original .eml of an attachment ticket.</summary>
    IReadOnlyList<StartWorkflowAttachmentPayload>? ExtraAttachments = null,
    /// <summary>
    /// Multi-form workflows: every connected form with its values and whether the requester filled it.
    /// Checked against the workflow's multi-form settings before the request is created. Ignored for one-form workflows.
    /// </summary>
    IReadOnlyList<WorkflowInstanceFormWrite>? Forms = null,
    /// <summary>
    /// Internal only (Email Intake), never bound from a request body: where <see cref="Attachment"/> already sits in the
    /// tenant's blob container (<c>email-intake/…</c>). A workflow without a repository links this path to the ticket
    /// instead of dropping the file.
    /// </summary>
    string? AttachmentBlobPath = null,
    /// <summary>The first step's action the requester picked; null keeps the default ("Submit", else the first action).</summary>
    string? StartAction = null) : IRequest<StartWorkflowCommandResult>
{
    /// <summary>Set on the exception of a start that failed but left its request behind.</summary>
    public const string RequestKeptKey = "RequestKept";
}

/// <summary>The picked start action is not one of the first step's actions.</summary>
public sealed class WorkflowStartActionException(string action)
    : Exception($"'{action}' is not an action of the workflow's first step.");

/// <summary>Optional file uploaded during start (also supported via multipart on the API).</summary>
public record StartWorkflowAttachmentPayload(
    byte[] Content,
    string FileName,
    string? ContentType);

/// <summary>Result of StartWorkflow including bootstrap payload JSON.</summary>
public record StartWorkflowCommandResult(
    Guid InstanceId,
    int? FirstTransactionId = null,
    int? CurrentTransactionId = null,
    Guid? FormEntryId = null,
    Guid? ApAgentStepInstanceId = null,
    string? FormDataJson = null,
    string? FormDataBlobPath = null,
    IReadOnlyDictionary<string, object?>? StartPayload = null,
    string? ApAgentJobId = null,
    IReadOnlyList<string>? Skills = null,
    /// <summary>Exact body POSTed to AP Agent <c>/chat</c> (null when no AP job was enqueued).</summary>
    object? PythonInput = null,
    /// <summary>Ticket/request number allocated for this instance (e.g. EXP-2026-92).</summary>
    string? RequestNo = null);
