using SaaSApp.BlobStorage;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>
/// EZOFIS built-in storage: the tenant's Azure Blob container (ezts{tenantId}) when EzofisBlobStorage is configured,
/// otherwise local disk (dev). Same choice the router made before providers existed.
/// </summary>
internal sealed class EzofisStorageProvider : IStorageProvider
{
    private readonly IEzofisBlobStorageService _blobStorage;
    private readonly EzofisBlobRepositoryFileStorage _blobFiles;
    private readonly LocalRepositoryFileStorage _localFiles;

    public EzofisStorageProvider(
        IEzofisBlobStorageService blobStorage,
        EzofisBlobRepositoryFileStorage blobFiles,
        LocalRepositoryFileStorage localFiles)
    {
        _blobStorage = blobStorage;
        _blobFiles = blobFiles;
        _localFiles = localFiles;
    }

    public string Code => StorageRef.EzofisCode;

    // Local disk is always there as the dev fallback.
    public bool CanRead => true;

    private bool UseBlob => _blobStorage.IsConfigured;

    public Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken) =>
        UseBlob
            ? _blobFiles.SaveAsync(tenantId, relativePath, content, cancellationToken)
            : _localFiles.SaveAsync(tenantId, relativePath, content, cancellationToken);

    public Task<Stream> OpenReadAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken) =>
        UseBlob
            ? _blobFiles.OpenReadAsync(tenantId, relativePath, cancellationToken)
            : _localFiles.OpenReadAsync(tenantId, relativePath, cancellationToken);

    public Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken) =>
        UseBlob
            ? _blobFiles.ReadRangeAsync(tenantId, relativePath, offset, length, cancellationToken)
            : _localFiles.ReadRangeAsync(tenantId, relativePath, offset, length, cancellationToken);

    public Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken) =>
        UseBlob
            ? _blobFiles.DeleteAsync(tenantId, relativePath, cancellationToken)
            : _localFiles.DeleteAsync(tenantId, relativePath, cancellationToken);

    public Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken) =>
        UseBlob
            ? _blobFiles.CopyAsync(tenantId, sourceRelativePath, destinationRelativePath, cancellationToken)
            : _localFiles.CopyAsync(tenantId, sourceRelativePath, destinationRelativePath, cancellationToken);
}
