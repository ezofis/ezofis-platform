using Azure;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Sas;
using SaaSApp.BlobStorage;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>Repository files on Azure Blob (EZOFIS provider) — one container per tenant (ezts + tenantId).
/// Used through <see cref="EzofisStorageProvider"/>; the router has already chosen EZOFIS.</summary>
internal sealed class EzofisBlobRepositoryFileStorage
{
    /// <summary>Read-ahead buffer for the seekable blob stream. The PDF viewer asks for 512 KB ranges;
    /// a bigger buffer would pull several unused MB from Azure per request (slow on poor links).</summary>
    private const int ReadBufferSize = 1024 * 1024;

    private readonly IEzofisBlobStorageService _blobStorage;

    public EzofisBlobRepositoryFileStorage(IEzofisBlobStorageService blobStorage) =>
        _blobStorage = blobStorage;

    public async Task<string> SaveAsync(
        Guid tenantId,
        string blobPath,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        EnsureConfigured();

        var client = _blobStorage.GetBlobClient(tenantId, blobPath);
        await client.UploadAsync(content, overwrite: true, cancellationToken);
        return blobPath;
    }

    public async Task<Stream> OpenReadAsync(
        Guid tenantId,
        string relativePath,
        CancellationToken cancellationToken = default)
    {
        EnsureConfigured();

        var client = _blobStorage.GetBlobClient(tenantId, relativePath, createContainerIfNotExists: false);

        // Seekable stream with a known Length: FileStreamResult(EnableRangeProcessing) can then answer
        // HTTP Range requests by seeking, so the PDF viewer loads only the pages it shows instead of
        // the whole file. (DownloadStreamingAsync returned a forward-only stream, which made every
        // range request download the full blob.) OpenReadAsync reads the blob's properties itself, so
        // no separate ExistsAsync round trip: the viewer makes many small requests.
        try
        {
            return await client.OpenReadAsync(
                new BlobOpenReadOptions(allowModifications: false) { BufferSize = ReadBufferSize },
                cancellationToken);
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            throw new FileNotFoundException("Repository file not found in blob storage.", relativePath);
        }
    }

    /// <summary>One ranged download: no properties call, only the bytes asked for.</summary>
    public async Task<byte[]> ReadRangeAsync(
        Guid tenantId,
        string relativePath,
        long offset,
        int length,
        CancellationToken cancellationToken = default)
    {
        EnsureConfigured();

        var client = _blobStorage.GetBlobClient(tenantId, relativePath, createContainerIfNotExists: false);
        try
        {
            var result = await client.DownloadContentAsync(
                new BlobDownloadOptions { Range = new HttpRange(offset, length) },
                cancellationToken);
            return result.Value.Content.ToArray();
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            throw new FileNotFoundException("Repository file not found in blob storage.", relativePath);
        }
    }

    public async Task<string> CopyAsync(
        Guid tenantId,
        string sourceRelativePath,
        string destinationRelativePath,
        CancellationToken cancellationToken = default)
    {
        EnsureConfigured();

        var source = _blobStorage.GetBlobClient(tenantId, sourceRelativePath, createContainerIfNotExists: false);
        if (!await source.ExistsAsync(cancellationToken))
            throw new FileNotFoundException("Repository file not found in blob storage.", sourceRelativePath);

        var destination = _blobStorage.GetBlobClient(tenantId, destinationRelativePath);

        // Server-side copy inside the storage account: no bytes pass through the API, so a 10 GB
        // export does not hit request timeouts. A short read SAS authorises the source explicitly.
        var sourceUri = source.CanGenerateSasUri
            ? source.GenerateSasUri(BlobSasPermissions.Read, DateTimeOffset.UtcNow.AddHours(2))
            : source.Uri;

        var operation = await destination.StartCopyFromUriAsync(sourceUri, cancellationToken: cancellationToken);
        await operation.WaitForCompletionAsync(cancellationToken);
        return destinationRelativePath.Replace('\\', '/').TrimStart('/');
    }

    public async Task DeleteAsync(
        Guid tenantId,
        string relativePath,
        CancellationToken cancellationToken = default)
    {
        EnsureConfigured();

        if (string.IsNullOrWhiteSpace(relativePath))
            return;

        var client = _blobStorage.GetBlobClient(tenantId, relativePath.Trim().Replace('\\', '/'), createContainerIfNotExists: false);
        await client.DeleteIfExistsAsync(cancellationToken: cancellationToken);
    }

    private void EnsureConfigured()
    {
        if (!_blobStorage.IsConfigured)
            throw new InvalidOperationException("EzofisBlobStorage is not configured.");
    }

    // Intentionally not using original file name in blob path:
    // path is stable and UI/file name is stored in DB.
}
