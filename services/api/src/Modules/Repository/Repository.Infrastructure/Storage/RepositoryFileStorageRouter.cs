using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>
/// The single repository file path: every caller of <see cref="IRepositoryFileStorage"/> lands here, and the
/// router hands the call to the <see cref="IStorageProvider"/> registered for the file's provider code
/// (EZOFIS → Azure Blob, or local disk in dev). A new storage is a new provider class, not a new upload path.
/// </summary>
internal sealed class RepositoryFileStorageRouter : IRepositoryFileStorage
{
    private readonly IReadOnlyDictionary<string, IStorageProvider> _providers;

    public RepositoryFileStorageRouter(IEnumerable<IStorageProvider> providers) =>
        _providers = providers.ToDictionary(p => StorageRef.NormalizeCode(p.Code), StringComparer.Ordinal);

    public Task<string> SaveAsync(
        Guid tenantId,
        Guid repositoryId,
        Guid itemId,
        string fileName,
        Stream content,
        StorageRef storage,
        string? storageRelativePath = null,
        CancellationToken cancellationToken = default)
    {
        var provider = Resolve(storage);
        var relativePath = storageRelativePath
            ?? RepositoryFilePathHelper.BuildFlatRelativePath(repositoryId, itemId, fileName);
        return provider.SaveAsync(tenantId, storage, relativePath, content, cancellationToken);
    }

    public Task<Stream> OpenReadAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default) =>
        Resolve(storage).OpenReadAsync(tenantId, storage, relativePath, cancellationToken);

    public Task<byte[]> ReadRangeAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        long offset,
        int length,
        CancellationToken cancellationToken = default) =>
        Resolve(storage).ReadRangeAsync(tenantId, storage, relativePath, offset, length, cancellationToken);

    public Task DeleteAsync(
        Guid tenantId,
        string relativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default) =>
        Resolve(storage).DeleteAsync(tenantId, storage, relativePath, cancellationToken);

    public Task<string> CopyAsync(
        Guid tenantId,
        string sourceRelativePath,
        string destinationRelativePath,
        StorageRef storage,
        CancellationToken cancellationToken = default) =>
        Resolve(storage).CopyAsync(tenantId, storage, sourceRelativePath, destinationRelativePath, cancellationToken);

    public bool CanRead(StorageRef storage) =>
        _providers.TryGetValue(StorageRef.NormalizeCode(storage.Code), out var provider) && provider.CanRead;

    private IStorageProvider Resolve(StorageRef storage)
    {
        var code = StorageRef.NormalizeCode(storage.Code);
        if (_providers.TryGetValue(code, out var provider))
            return provider;

        throw new NotSupportedException($"Storage provider '{code}' is not implemented.");
    }
}
