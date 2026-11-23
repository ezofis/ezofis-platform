namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Archive workflow attachment: blob + repository item + WorkflowAttachments + processAddon.
/// </summary>
public interface IWorkflowAttachmentArchiveService
{
    Task<WorkflowAttachmentArchiveResult> UploadAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid repositoryId,
        Stream fileStream,
        string fileName,
        string? contentType,
        long? fileSize,
        string? metadataJson,
        int? transactionId,
        Guid userId,
        CancellationToken cancellationToken = default,
        bool allowIncompleteFolderMetadata = false,
        WorkflowAttachmentKind kind = WorkflowAttachmentKind.Upload);

    /// <summary>
    /// Promote a pre-ticket staged fileId into archive + WorkflowAttachments + processAddon.
    /// <paramref name="namingFieldFallback"/> (typically the ticket's reference number) fills the
    /// repository's naming field only when it has no value from the stage row/OCR and isn't the
    /// literal uploaded-file-name field -- see RepositoryNamingFieldMetadataInjector.
    /// </summary>
    Task<WorkflowAttachmentArchiveResult?> PromoteFromStageAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid repositoryId,
        Guid stageId,
        int? transactionId,
        Guid userId,
        CancellationToken cancellationToken = default,
        bool allowIncompleteFolderMetadata = false,
        string? formJsonId = null,
        string? namingFieldFallback = null);

    /// <summary>
    /// Link an already-archived repository item to the ticket (WorkflowAttachments + processAddon). No re-upload.
    /// When <paramref name="namingFieldFallback"/> is set (typically the ticket reference number), fills the
    /// repository naming field if it is still empty or only holds the upload file name.
    /// </summary>
    Task<WorkflowAttachmentArchiveResult?> AttachExistingArchiveItemAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid repositoryId,
        Guid itemId,
        string? fileName,
        int? transactionId,
        Guid userId,
        CancellationToken cancellationToken = default,
        string? namingFieldFallback = null);
}

/// <summary>Where a ticket attachment comes from; decides its stored name and whether it is the ticket's main document.</summary>
public enum WorkflowAttachmentKind
{
    /// <summary>Uploaded to the ticket: named by the repository's naming field (e.g. the request number), as before.</summary>
    Upload = 0,

    /// <summary>Taken out of another attachment (e.g. a file inside the source email): keeps its own file name.</summary>
    Extracted = 1,

    /// <summary>Produced by a workflow step (generated PDF, quote document): keeps its own file name and is a main document
    /// (<c>isOriginal</c>), so the viewer shows it first.</summary>
    Generated = 2,
}

/// <summary>Remembers which ticket attachments a workflow step generated (see <see cref="WorkflowAttachmentKind.Generated"/>).</summary>
public interface IWorkflowGeneratedAttachmentStore
{
    Task MarkGeneratedAsync(Guid workflowId, Guid instanceId, Guid itemId, string fileName, CancellationToken cancellationToken = default);

    /// <summary>Repository item ids of the instance's generated attachments.</summary>
    Task<IReadOnlySet<Guid>> ListGeneratedItemIdsAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default);
}

public sealed record WorkflowAttachmentArchiveResult(
    Guid AttachmentId,
    Guid ItemId,
    Guid RepositoryId,
    Guid WorkflowId,
    Guid WorkflowInstanceId,
    int ProcessAddonId,
    string FileName,
    string FilePath,
    string StorageProviderCode,
    int FileVersion,
    Guid? LeafFolderId,
    IReadOnlyList<string> FolderNames);
