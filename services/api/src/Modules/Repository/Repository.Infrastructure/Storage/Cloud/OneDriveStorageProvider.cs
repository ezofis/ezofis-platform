using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>
/// Microsoft OneDrive through Graph, addressed by path under a root folder (default <c>/EZOFIS</c>; binding RootPath
/// or connector setting <c>rootPath</c>). Connector setting <c>driveId</c> targets a specific drive, else the user's own.
/// Writes create missing folders; delete goes to the OneDrive recycle bin.
/// </summary>
internal sealed class OneDriveStorageProvider : CloudStorageProviderBase
{
    private const string GraphBase = "https://graph.microsoft.com/v1.0";

    /// <summary>Simple PUT limit; larger files use an upload session.</summary>
    internal const long SimpleUploadLimit = 4L * 1024 * 1024;

    /// <summary>Upload-session chunk: must be a multiple of 320 KiB (Graph rule). 32 × 320 KiB = 10 MiB.</summary>
    internal const int SessionChunkSize = 32 * 320 * 1024;

    /// <summary>Pre-authenticated download URLs (valid about an hour) and sizes, so viewer ranges skip the metadata call.</summary>
    private static readonly ConcurrentDictionary<string, (string Url, long Size, DateTimeOffset ExpiresAt)> DownloadUrls = new();

    public OneDriveStorageProvider(StorageBindingResolver bindings, IStorageConnectorAccess connectors, IHttpClientFactory httpClientFactory)
        : base(bindings, connectors, httpClientFactory)
    {
    }

    public override string Code => StorageProviderNames.OneDrive;

    public override async Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var itemPath = ItemPath(context, relativePath);
        var body = await EnsureSeekableAsync(content, cancellationToken);
        var start = body.Position;
        var size = body.Length - start;

        try
        {
            if (size <= SimpleUploadLimit)
            {
                using var response = await SendAsync(context, () =>
                {
                    body.Position = start;
                    var request = new HttpRequestMessage(HttpMethod.Put,
                        $"{DriveBase(context)}/root:/{itemPath}:/content?@microsoft.graph.conflictBehavior=replace");
                    var streamContent = new StreamContent(new NonDisposingStream(body));
                    streamContent.Headers.ContentType = new MediaTypeHeaderValue(CloudPaths.ContentTypeFor(relativePath));
                    streamContent.Headers.ContentLength = size;
                    request.Content = streamContent;
                    return request;
                }, cancellationToken);
                await EnsureSuccessAsync(response, context, "upload", relativePath, cancellationToken);
            }
            else
            {
                await UploadWithSessionAsync(context, itemPath, relativePath, body, start, size, cancellationToken);
            }
        }
        finally
        {
            if (!ReferenceEquals(body, content))
                await body.DisposeAsync();
        }

        Forget(context, relativePath);
        return relativePath.Replace('\\', '/');
    }

    private async Task UploadWithSessionAsync(
        CloudContext context, string itemPath, string relativePath, Stream body, long start, long size, CancellationToken cancellationToken)
    {
        string uploadUrl;
        using (var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Post,
                   $"{DriveBase(context)}/root:/{itemPath}:/createUploadSession")
               {
                   Content = new StringContent(
                       """{"item":{"@microsoft.graph.conflictBehavior":"replace"}}""", Encoding.UTF8, "application/json")
               }, cancellationToken))
        {
            await EnsureSuccessAsync(response, context, "upload", relativePath, cancellationToken);
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
            uploadUrl = doc.RootElement.GetProperty("uploadUrl").GetString()
                ?? throw new InvalidOperationException("OneDrive did not return an upload URL.");
        }

        var buffer = new byte[SessionChunkSize];
        long sent = 0;
        while (sent < size)
        {
            var count = (int)Math.Min(SessionChunkSize, size - sent);
            body.Position = start + sent;
            await body.ReadExactlyAsync(buffer.AsMemory(0, count), cancellationToken);
            var chunkStart = sent;

            // The upload URL is pre-authorised: Graph rejects an Authorization header on it.
            using var response = await SendAsync(context, () =>
            {
                var request = new HttpRequestMessage(HttpMethod.Put, uploadUrl);
                var chunk = new ByteArrayContent(buffer, 0, count);
                chunk.Headers.ContentLength = count;
                chunk.Headers.ContentRange = new ContentRangeHeaderValue(chunkStart, chunkStart + count - 1, size);
                request.Content = chunk;
                return request;
            }, cancellationToken, authorize: false);

            if (!response.IsSuccessStatusCode)
            {
                await TryCancelSessionAsync(uploadUrl);
                await EnsureSuccessAsync(response, context, "upload", relativePath, cancellationToken);
            }

            sent += count;
        }
    }

    private async Task TryCancelSessionAsync(string uploadUrl)
    {
        try
        {
            using var client = CreateClient();
            using var _ = await client.DeleteAsync(uploadUrl);
        }
        catch (Exception)
        {
            // best effort: unfinished sessions expire on their own
        }
    }

    protected override async Task<long> GetSizeAsync(CloudContext context, string relativePath, CancellationToken cancellationToken) =>
        (await GetDownloadAsync(context, relativePath, cancellationToken)).Size;

    public override async Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken) =>
        await ReadRangeCoreAsync(await GetContextAsync(storage, cancellationToken), relativePath, offset, length, cancellationToken);

    protected override async Task<byte[]> ReadRangeCoreAsync(CloudContext context, string relativePath, long offset, int length, CancellationToken cancellationToken)
    {
        if (length <= 0)
            return [];

        for (var attempt = 0; attempt < 2; attempt++)
        {
            var download = await GetDownloadAsync(context, relativePath, cancellationToken);
            if (offset >= download.Size)
                return [];

            using var response = await SendAsync(context, () =>
            {
                var request = new HttpRequestMessage(HttpMethod.Get, download.Url);
                request.Headers.Range = new RangeHeaderValue(offset, Math.Min(offset + length, download.Size) - 1);
                return request;
            }, cancellationToken, authorize: false);

            // The pre-signed URL expired (or the file changed): look it up again once.
            if (attempt == 0 && response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.NotFound or HttpStatusCode.Gone)
            {
                Forget(context, relativePath);
                continue;
            }

            if (response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
                return [];
            await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
            return await response.Content.ReadAsByteArrayAsync(cancellationToken);
        }

        throw new FileNotFoundException("This file was removed from OneDrive.", relativePath);
    }

    public override async Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            return;
        var context = await GetContextAsync(storage, cancellationToken);
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Delete,
            $"{DriveBase(context)}/root:/{ItemPath(context, relativePath)}"), cancellationToken);
        Forget(context, relativePath);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return;
        await EnsureSuccessAsync(response, context, "delete", relativePath, cancellationToken);
    }

    /// <summary>
    /// Copy by streaming through the API (download URL → upload). Graph's own copy is asynchronous and needs the
    /// target folder to exist; the files moved here (monitor → archive) are document-sized.
    /// </summary>
    public override async Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken)
    {
        await using var source = await OpenReadAsync(tenantId, storage, sourceRelativePath, cancellationToken);
        await SaveAsync(tenantId, storage, destinationRelativePath, source, cancellationToken);
        return destinationRelativePath.Replace('\\', '/').TrimStart('/');
    }

    /// <summary>
    /// Deletes the folder when it has no children (childCount 0 and an empty children list). The delete carries the
    /// folder's eTag (If-Match), so a file added between the check and the delete makes Graph refuse it (412) and
    /// the folder stays. A deleted folder
    /// goes to the OneDrive recycle bin; the next upload to that path creates it again.
    /// </summary>
    public override async Task<bool> DeleteFolderIfEmptyAsync(Guid tenantId, StorageRef storage, string folderRelativePath, CancellationToken cancellationToken)
    {
        if (CloudPaths.Segments(folderRelativePath).Length == 0)
            return false;

        var context = await GetContextAsync(storage, cancellationToken);
        var url = $"{DriveBase(context)}/root:/{ItemPath(context, folderRelativePath)}";

        string? eTag;
        using (var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get, $"{url}?select=folder,eTag"), cancellationToken))
        {
            if (response.StatusCode == HttpStatusCode.NotFound)
                return true;
            await EnsureSuccessAsync(response, context, "read", folderRelativePath, cancellationToken);
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
            if (!IsEmptyFolder(doc.RootElement))
                return false;
            eTag = doc.RootElement.TryGetProperty("eTag", out var tag) ? tag.GetString() : null;
        }

        // childCount can lag just after an upload into the folder: list the children too, and keep the folder if
        // that shows anything (or cannot be read).
        using (var children = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get, $"{url}:/children?$top=1&$select=id"), cancellationToken))
        {
            if (!children.IsSuccessStatusCode)
                return false;
            using var doc = JsonDocument.Parse(await children.Content.ReadAsStringAsync(cancellationToken));
            if (!doc.RootElement.TryGetProperty("value", out var value) || value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > 0)
                return false;
        }

        using var delete = await SendAsync(context, () =>
        {
            var request = new HttpRequestMessage(HttpMethod.Delete, url);
            if (!string.IsNullOrEmpty(eTag))
                request.Headers.TryAddWithoutValidation("If-Match", eTag);
            return request;
        }, cancellationToken);
        if (delete.StatusCode == HttpStatusCode.NotFound)
            return true;
        if (delete.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.Conflict)
            return false;
        await EnsureSuccessAsync(delete, context, "delete", folderRelativePath, cancellationToken);
        return true;
    }

    /// <summary>A Graph driveItem that is a folder with <c>childCount</c> 0.</summary>
    internal static bool IsEmptyFolder(JsonElement item) =>
        item.TryGetProperty("folder", out var folder)
        && folder.TryGetProperty("childCount", out var count)
        && count.ValueKind == JsonValueKind.Number
        && count.GetInt64() == 0;

    private async Task<(string Url, long Size)> GetDownloadAsync(CloudContext context, string relativePath, CancellationToken cancellationToken)
    {
        var key = CacheKey(context, relativePath);
        if (DownloadUrls.TryGetValue(key, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
            return (cached.Url, cached.Size);

        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get,
            $"{DriveBase(context)}/root:/{ItemPath(context, relativePath)}?select=size,@microsoft.graph.downloadUrl"), cancellationToken);
        await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        var url = doc.RootElement.GetProperty("@microsoft.graph.downloadUrl").GetString()
            ?? throw new InvalidOperationException("OneDrive did not return a download URL.");
        var size = doc.RootElement.GetProperty("size").GetInt64();
        DownloadUrls[key] = (url, size, DateTimeOffset.UtcNow.AddMinutes(30));
        return (url, size);
    }

    private static void Forget(CloudContext context, string relativePath) =>
        DownloadUrls.TryRemove(CacheKey(context, relativePath), out _);

    private static string CacheKey(CloudContext context, string relativePath) =>
        $"{context.ConnectorId:N}|{context.Binding.Id:N}|{relativePath.Replace('\\', '/').Trim('/')}";

    internal static string DriveBase(CloudContext context)
    {
        var driveId = CloudPaths.Setting(context, "driveId");
        return string.IsNullOrWhiteSpace(driveId)
            ? $"{GraphBase}/me/drive"
            : $"{GraphBase}/drives/{Uri.EscapeDataString(driveId.Trim())}";
    }

    /// <summary>Root + logical path, each segment cleaned for OneDrive and percent-encoded for the URL.</summary>
    internal static string ItemPath(CloudContext context, string relativePath)
    {
        var root = context.Binding.RootPath ?? CloudPaths.Setting(context, "rootPath") ?? CloudPaths.DefaultRoot;
        var segments = CloudPaths.Segments(root).Concat(CloudPaths.Segments(relativePath))
            .Select(CloudPaths.OneDriveSegment)
            .Select(Uri.EscapeDataString);
        return string.Join('/', segments);
    }
}
