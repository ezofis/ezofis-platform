namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// The one entry point for repository file bytes. Every upload, read, delete and copy goes through here;
/// the implementation dispatches to the storage provider named by <see cref="StorageRef"/>
/// (EZOFIS blob today; cloud providers plug in behind the same calls).
/// </summary>
public interface IRepositoryFileStorage
{
    Task<string> SaveAsync(
        Guid tenantId,
        Guid repositoryId,
        Guid itemId,
        string fileName,
        Stream content,
        StorageRef storage,
        string? storageRelativePath = null,
        CancellationToken cancellationToken = default);

    Task<Stream> OpenReadAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default);

    /// <summary>Deletes a blob/file at <paramref name="relativePath"/> if it exists (best-effort for monitor cleanup).</summary>
    Task DeleteAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Copies a stored file to <paramref name="destinationRelativePath"/> inside the same storage,
    /// without streaming the bytes through the API (server-side blob copy / local file copy).
    /// Used when exporting large staged files. Returns the destination relative path.
    /// </summary>
    Task<string> CopyAsync(
        Guid tenantId,
        string sourceRelativePath,
        string destinationRelativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// After a file has left <paramref name="filePath"/> (moved or deleted): removes its folder, then the folder
    /// above, while they are empty, at most <paramref name="maxLevels"/> levels and never the first two path
    /// segments (<c>archive/{repository}</c>). Only storages with real folders (OneDrive, Google Drive) remove
    /// anything; on blob and GCP a folder is a path prefix that is already gone with its last file.
    /// The folder holding <paramref name="keepPath"/> (where the file moved to) and every folder above it are never
    /// touched, whatever an emptiness check says: a OneDrive folder delete takes its contents with it.
    /// </summary>
    Task DeleteEmptyParentFoldersAsync(
        Guid tenantId,
        string filePath,
        int maxLevels,
        StorageRef storage,
        CancellationToken cancellationToken = default,
        string? keepPath = null);

    bool CanRead(StorageRef storage);

    /// <summary>
    /// Reads <paramref name="length"/> bytes from <paramref name="offset"/> (fewer at the end of the file).
    /// Blob storage reads just that range in one request, for the page-by-page PDF viewer.
    /// </summary>
    Task<byte[]> ReadRangeAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        long offset,
        int length,
        CancellationToken cancellationToken = default);
}
