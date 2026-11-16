using Microsoft.Extensions.Options;
using SaaSApp.Repository.Infrastructure.Options;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>Repository files on local disk (dev without blob storage). Used through <see cref="EzofisStorageProvider"/>.</summary>
internal sealed class LocalRepositoryFileStorage
{
    private readonly RepositoryFileStorageOptions _options;

    public LocalRepositoryFileStorage(IOptions<RepositoryFileStorageOptions> options) =>
        _options = options.Value;

    public async Task<string> SaveAsync(
        Guid tenantId,
        string relativePath,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        var fullPath = GetFullPath(tenantId, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);

        await using var file = File.Create(fullPath);
        await content.CopyToAsync(file, cancellationToken);

        return NormalizeRelativePath(relativePath);
    }

    public Task<Stream> OpenReadAsync(
        Guid tenantId,
        string relativePath,
        CancellationToken cancellationToken = default)
    {
        var fullPath = GetFullPath(tenantId, relativePath);
        if (!File.Exists(fullPath))
            throw new FileNotFoundException("Repository file not found on disk.", fullPath);

        Stream stream = File.OpenRead(fullPath);
        return Task.FromResult(stream);
    }

    /// <summary>Reads <paramref name="length"/> bytes from <paramref name="offset"/> (fewer at the end of the file).</summary>
    public async Task<byte[]> ReadRangeAsync(
        Guid tenantId,
        string relativePath,
        long offset,
        int length,
        CancellationToken cancellationToken = default)
    {
        await using var stream = await OpenReadAsync(tenantId, relativePath, cancellationToken);
        stream.Seek(offset, SeekOrigin.Begin);
        var buffer = new byte[length];
        var read = 0;
        while (read < length)
        {
            var n = await stream.ReadAsync(buffer.AsMemory(read, length - read), cancellationToken);
            if (n == 0) break;
            read += n;
        }
        return read == length ? buffer : buffer[..read];
    }

    public Task DeleteAsync(
        Guid tenantId,
        string relativePath,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            return Task.CompletedTask;

        var fullPath = GetFullPath(tenantId, relativePath);
        if (File.Exists(fullPath))
            File.Delete(fullPath);

        // Unfinished large upload (chunks written into "<file>.part"; see LargeUploadStorage).
        if (File.Exists(fullPath + ".part"))
            File.Delete(fullPath + ".part");

        // Best-effort: remove empty monitor timestamp folder.
        try
        {
            var dir = Path.GetDirectoryName(fullPath);
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any())
                Directory.Delete(dir);
        }
        catch (IOException)
        {
            // ignore
        }

        return Task.CompletedTask;
    }

    public async Task<string> CopyAsync(
        Guid tenantId,
        string sourceRelativePath,
        string destinationRelativePath,
        CancellationToken cancellationToken = default)
    {
        var sourcePath = GetFullPath(tenantId, sourceRelativePath);
        if (!File.Exists(sourcePath))
            throw new FileNotFoundException("Repository file not found on disk.", sourcePath);

        var destinationPath = GetFullPath(tenantId, destinationRelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(destinationPath)!);

        // Stream copy with a large buffer: never loads the whole file into memory.
        await using (var source = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, useAsync: true))
        await using (var destination = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None, 1024 * 1024, useAsync: true))
        {
            await source.CopyToAsync(destination, 1024 * 1024, cancellationToken);
        }

        return NormalizeRelativePath(destinationRelativePath);
    }

    /// <summary>Absolute disk path for a tenant-relative path (guards against escaping the root).</summary>
    internal string GetFullPath(Guid tenantId, string relativePath)
    {
        var root = Path.GetFullPath(_options.LocalRootPath);
        var combined = Path.GetFullPath(Path.Combine(
            root,
            tenantId.ToString("N"),
            relativePath.Replace('/', Path.DirectorySeparatorChar)));
        if (!combined.StartsWith(root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Invalid file path.");
        return combined;
    }

    private static string NormalizeRelativePath(string path) =>
        path.Replace('\\', '/');
}
