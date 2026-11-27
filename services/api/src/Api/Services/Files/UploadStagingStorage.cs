using System.Text;
using Azure;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Blobs.Specialized;
using Microsoft.Extensions.Options;
using SaaSApp.BlobStorage;

namespace SaaSApp.Api.Services.Files;

/// <summary>Thrown when an upload's chunks are not all stored yet.</summary>
public sealed class UploadChunksMissingException : InvalidOperationException
{
    public UploadChunksMissingException(IReadOnlyList<int> missing)
        : base($"{missing.Count} chunk(s) are missing or have the wrong size.")
    {
        Missing = missing;
    }

    public IReadOnlyList<int> Missing { get; }
}

/// <summary>
/// Where the bytes of an upload wait until it is finished: the organization's file storage (Azure, its own container) or,
/// without file storage (local development), a local folder. Paths are relative (<c>mcp-uploads/yyyy/MM/dd/{id}</c>).
/// </summary>
public interface IUploadStagingStorage
{
    /// <summary>Stores a whole file from <paramref name="content"/> (already limited by the caller). Returns the bytes written.</summary>
    Task<long> WriteAsync(Guid tenantId, string path, Stream content, string contentType, CancellationToken ct);

    /// <summary>Stores chunk <paramref name="index"/> (any order, again overwrites).</summary>
    Task WriteChunkAsync(Guid tenantId, string path, int index, int chunkBytes, Stream content, CancellationToken ct);

    /// <summary>Chunks stored with the right size.</summary>
    Task<IReadOnlyList<int>> ListChunksAsync(Guid tenantId, string path, int chunkBytes, long sizeBytes, CancellationToken ct);

    /// <summary>Joins the chunks into the file. Throws <see cref="UploadChunksMissingException"/> when some are missing.</summary>
    Task<long> CommitChunksAsync(Guid tenantId, string path, int chunkBytes, long sizeBytes, string contentType, CancellationToken ct);

    Task<Stream> OpenReadAsync(Guid tenantId, string path, CancellationToken ct);

    /// <summary>Best effort: removes the file and any chunks.</summary>
    Task DeleteAsync(Guid tenantId, string path, CancellationToken ct);
}

/// <summary><see cref="IUploadStagingStorage"/> on Azure blobs (chunks are blocks of one block blob) or a local folder.</summary>
public sealed class UploadStagingStorage : IUploadStagingStorage
{
    private readonly IEzofisBlobStorageService _blobs;
    private readonly IOptionsMonitor<FilesOptions> _options;

    public UploadStagingStorage(IEzofisBlobStorageService blobs, IOptionsMonitor<FilesOptions> options)
    {
        _blobs = blobs;
        _options = options;
    }

    private bool UseBlobs => _blobs.IsConfigured;

    public async Task<long> WriteAsync(Guid tenantId, string path, Stream content, string contentType, CancellationToken ct)
    {
        if (UseBlobs)
        {
            var blob = _blobs.GetBlobClient(tenantId, path);
            await blob.UploadAsync(content, new BlobUploadOptions { HttpHeaders = new BlobHttpHeaders { ContentType = contentType } }, ct);
            var props = await blob.GetPropertiesAsync(cancellationToken: ct);
            return props.Value.ContentLength;
        }

        var full = LocalPath(tenantId, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        await using var file = new FileStream(full, FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024, useAsync: true);
        await content.CopyToAsync(file, 1024 * 1024, ct);
        return file.Length;
    }

    public async Task WriteChunkAsync(Guid tenantId, string path, int index, int chunkBytes, Stream content, CancellationToken ct)
    {
        if (UseBlobs)
        {
            // The SDK retries with a seekable body; a chunk is at most ChunkBytes.
            await using var buffer = new MemoryStream();
            await content.CopyToAsync(buffer, ct);
            buffer.Position = 0;
            await Block(tenantId, path).StageBlockAsync(BlockId(index), buffer, cancellationToken: ct);
            return;
        }

        var part = LocalPath(tenantId, path) + ".chunks";
        Directory.CreateDirectory(part);
        await using var file = new FileStream(Path.Combine(part, index.ToString("D6")), FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024, useAsync: true);
        await content.CopyToAsync(file, 1024 * 1024, ct);
    }

    public async Task<IReadOnlyList<int>> ListChunksAsync(Guid tenantId, string path, int chunkBytes, long sizeBytes, CancellationToken ct)
    {
        var total = TotalChunks(sizeBytes, chunkBytes);
        var sizes = await ChunkSizesAsync(tenantId, path, ct);
        return Enumerable.Range(0, total)
            .Where(i => sizes.TryGetValue(i, out var size) && size == ExpectedChunkSize(i, total, chunkBytes, sizeBytes))
            .ToList();
    }

    public async Task<long> CommitChunksAsync(Guid tenantId, string path, int chunkBytes, long sizeBytes, string contentType, CancellationToken ct)
    {
        var total = TotalChunks(sizeBytes, chunkBytes);
        var have = await ListChunksAsync(tenantId, path, chunkBytes, sizeBytes, ct);
        if (have.Count != total)
            throw new UploadChunksMissingException(Enumerable.Range(0, total).Except(have).ToList());

        if (UseBlobs)
        {
            var block = Block(tenantId, path);
            await block.CommitBlockListAsync(
                Enumerable.Range(0, total).Select(BlockId),
                new CommitBlockListOptions { HttpHeaders = new BlobHttpHeaders { ContentType = contentType } },
                ct);
            var props = await block.GetPropertiesAsync(cancellationToken: ct);
            return props.Value.ContentLength;
        }

        var full = LocalPath(tenantId, path);
        var part = full + ".chunks";
        await using (var target = new FileStream(full, FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024, useAsync: true))
        {
            for (var i = 0; i < total; i++)
            {
                await using var chunk = File.OpenRead(Path.Combine(part, i.ToString("D6")));
                await chunk.CopyToAsync(target, 1024 * 1024, ct);
            }
        }

        Directory.Delete(part, recursive: true);
        return new FileInfo(full).Length;
    }

    public async Task<Stream> OpenReadAsync(Guid tenantId, string path, CancellationToken ct)
    {
        if (UseBlobs)
            return await _blobs.GetBlobClient(tenantId, path, createContainerIfNotExists: false).OpenReadAsync(cancellationToken: ct);
        return new FileStream(LocalPath(tenantId, path), FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, useAsync: true);
    }

    public async Task DeleteAsync(Guid tenantId, string path, CancellationToken ct)
    {
        try
        {
            if (UseBlobs)
            {
                // A blob with only uncommitted blocks cannot be deleted; Azure drops those blocks after 7 days.
                await _blobs.GetBlobClient(tenantId, path, createContainerIfNotExists: false).DeleteIfExistsAsync(cancellationToken: ct);
                return;
            }

            var full = LocalPath(tenantId, path);
            if (File.Exists(full))
                File.Delete(full);
            if (Directory.Exists(full + ".chunks"))
                Directory.Delete(full + ".chunks", recursive: true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or RequestFailedException)
        {
            // Best effort: the sweep tries again later only for rows it still lists.
        }
    }

    public static int TotalChunks(long sizeBytes, int chunkBytes) => (int)((sizeBytes + chunkBytes - 1) / chunkBytes);

    public static long ExpectedChunkSize(int index, int total, int chunkBytes, long sizeBytes) =>
        index < total - 1 ? chunkBytes : sizeBytes - (long)chunkBytes * (total - 1);

    private async Task<Dictionary<int, long>> ChunkSizesAsync(Guid tenantId, string path, CancellationToken ct)
    {
        var sizes = new Dictionary<int, long>();
        if (UseBlobs)
        {
            try
            {
                var list = await Block(tenantId, path).GetBlockListAsync(BlockListTypes.Uncommitted, cancellationToken: ct);
                foreach (var b in list.Value.UncommittedBlocks)
                {
                    if (TryParseBlockId(b.Name, out var i))
                        sizes[i] = b.SizeLong;
                }
            }
            catch (RequestFailedException ex) when (ex.Status == 404)
            {
                // No chunk yet.
            }

            return sizes;
        }

        var part = LocalPath(tenantId, path) + ".chunks";
        if (!Directory.Exists(part))
            return sizes;
        foreach (var file in Directory.EnumerateFiles(part))
        {
            if (int.TryParse(Path.GetFileName(file), out var i))
                sizes[i] = new FileInfo(file).Length;
        }

        return sizes;
    }

    private BlockBlobClient Block(Guid tenantId, string path) =>
        _blobs.GetTenantContainer(tenantId, createIfNotExists: true).GetBlockBlobClient(path);

    private static string BlockId(int index) => Convert.ToBase64String(Encoding.ASCII.GetBytes($"chk-{index:D6}"));

    private static bool TryParseBlockId(string id, out int index)
    {
        index = -1;
        try
        {
            var raw = Encoding.ASCII.GetString(Convert.FromBase64String(id));
            return raw.StartsWith("chk-", StringComparison.Ordinal) && int.TryParse(raw.AsSpan(4), out index) && index >= 0;
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private string LocalPath(Guid tenantId, string path)
    {
        var root = _options.CurrentValue.LocalFolder;
        if (string.IsNullOrWhiteSpace(root))
            root = Path.Combine(Path.GetTempPath(), "ezofis-uploads");
        // Paths are built by UploadSessionService (no "..", no rooted parts); keep it so even if that ever changes.
        var safe = string.Join(Path.DirectorySeparatorChar, path.Split('/', '\\').Where(p => p.Length > 0 && p != "." && p != ".."));
        return Path.Combine(root, tenantId.ToString("N"), safe);
    }
}
