using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>
/// One storage backend (EZOFIS blob, GCP, OneDrive, Google Drive, ...). <see cref="RepositoryFileStorageRouter"/>
/// picks the provider whose <see cref="Code"/> matches the item's <see cref="StorageRef"/>; callers never use a
/// provider directly. Paths are the logical repository paths built by <see cref="RepositoryFilePathHelper"/>
/// (for example <c>archive/{repo}/{folders}/{file}</c>); each provider maps them to its own location.
/// </summary>
internal interface IStorageProvider
{
    /// <summary>Provider code, upper case (see <see cref="StorageRef.NormalizeCode"/>).</summary>
    string Code { get; }

    /// <summary>False when the provider is registered but not usable here (for example missing settings).</summary>
    bool CanRead { get; }

    /// <summary>Writes (or overwrites) the file at <paramref name="relativePath"/>; returns the stored path.</summary>
    Task<string> SaveAsync(
        Guid tenantId,
        StorageRef storage,
        string relativePath,
        Stream content,
        CancellationToken cancellationToken);

    /// <summary>Seekable stream with a known length where the backend allows it (HTTP Range for the viewer).</summary>
    Task<Stream> OpenReadAsync(
        Guid tenantId,
        StorageRef storage,
        string relativePath,
        CancellationToken cancellationToken);

    Task<byte[]> ReadRangeAsync(
        Guid tenantId,
        StorageRef storage,
        string relativePath,
        long offset,
        int length,
        CancellationToken cancellationToken);

    Task DeleteAsync(
        Guid tenantId,
        StorageRef storage,
        string relativePath,
        CancellationToken cancellationToken);

    /// <summary>Copy inside the same storage (server-side where the backend supports it); returns the destination path.</summary>
    Task<string> CopyAsync(
        Guid tenantId,
        StorageRef storage,
        string sourceRelativePath,
        string destinationRelativePath,
        CancellationToken cancellationToken);

    /// <summary>
    /// Removes the folder at <paramref name="folderRelativePath"/> when it holds nothing. True when the folder is
    /// gone afterwards (removed now, or already missing); false when it still has content or the backend has no
    /// real folders. Blob, local disk and GCP keep folders only as path prefixes, which vanish with their last
    /// file, so they keep this default. OneDrive and Google Drive have real folders and override it.
    /// </summary>
    Task<bool> DeleteFolderIfEmptyAsync(
        Guid tenantId,
        StorageRef storage,
        string folderRelativePath,
        CancellationToken cancellationToken) =>
        Task.FromResult(false);
}
