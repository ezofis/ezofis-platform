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
}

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
