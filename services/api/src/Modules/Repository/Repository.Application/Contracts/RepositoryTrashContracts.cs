namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// Folder (repository) Trash: delete moves a folder to Trash (<c>IsDeleted = true</c>); from Trash it can be
/// restored, or deleted for good (rows, per-folder tables and stored files).
/// </summary>
public interface IRepositoryTrashService
{
    /// <summary>Soft delete. False when the folder is not found or already in Trash.</summary>
    Task<bool> MoveToTrashAsync(Guid repositoryId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default);

    /// <summary>Brings a folder back from Trash. False when it is not in Trash.</summary>
    Task<bool> RestoreAsync(Guid repositoryId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Deletes a folder that is in Trash for good. Stored files are deleted first; if any of them cannot be
    /// deleted nothing is removed from the database, so the folder stays in Trash and the user can try again.
    /// Throws <see cref="InvalidOperationException"/> when the folder is still in use (see the message).
    /// </summary>
    Task<RepositoryPurgeResult> PurgeAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>
    /// What <see cref="PurgeAsync"/> would delete, changing nothing (design N-16, <c>?dry_run=true</c>): documents, stored
    /// files and the first documents by name. Null when the folder is not in Trash.
    /// </summary>
    Task<RepositoryPurgePreview?> PreviewPurgeAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default);
}

/// <param name="RepositoryId">The folder.</param>
/// <param name="Name">Its name.</param>
/// <param name="Documents">Documents in it (not counting older versions kept as separate rows that are deleted).</param>
/// <param name="StoredFiles">Stored files that would be deleted: every version, draft and history file.</param>
/// <param name="FirstDocuments">Up to 10 documents (id and file name), oldest first.</param>
/// <param name="Blocked">Why the delete would be refused now (in use by workflows, storage switch running), or null.</param>
public sealed record RepositoryPurgePreview(
    Guid RepositoryId,
    string Name,
    int Documents,
    int StoredFiles,
    IReadOnlyList<RepositoryPurgePreviewItem> FirstDocuments,
    string? Blocked);

public sealed record RepositoryPurgePreviewItem(Guid Id, string? Name);

/// <param name="Found">False when the folder is not in Trash.</param>
/// <param name="Purged">True when the folder and its data are gone.</param>
/// <param name="FilesDeleted">Stored files deleted (or already gone).</param>
/// <param name="FailedFiles">Files that could not be deleted (path and reason); the folder then stays in Trash.</param>
public sealed record RepositoryPurgeResult(
    bool Found,
    bool Purged,
    int FilesDeleted,
    IReadOnlyList<RepositoryPurgeFailure> FailedFiles)
{
    public static RepositoryPurgeResult NotFound { get; } = new(false, false, 0, []);
}

public sealed record RepositoryPurgeFailure(string FilePath, string Error);
