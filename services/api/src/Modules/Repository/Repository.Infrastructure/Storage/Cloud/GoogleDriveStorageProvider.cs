using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>
/// Google Drive (v3, scope drive.file). Drive has ids, not paths, and allows two files with one name, so a logical
/// path is walked folder by folder under a root folder (connector setting <c>rootFolderId</c>, else a folder named
/// <c>EZOFIS</c> in My Drive that EZOFIS creates). Ids are cached; a write to an existing name updates that file
/// rather than adding a duplicate. Delete moves the file to the Drive trash.
/// </summary>
internal sealed class GoogleDriveStorageProvider : CloudStorageProviderBase
{
    private const string ApiBase = "https://www.googleapis.com/drive/v3";
    private const string UploadBase = "https://www.googleapis.com/upload/drive/v3";
    private const string FolderMime = "application/vnd.google-apps.folder";

    /// <summary>(connector, logical folder path) → folder id; (connector, logical file path) → file id.</summary>
    private static readonly ConcurrentDictionary<string, string> FolderIds = new();
    private static readonly ConcurrentDictionary<string, (string Id, DateTimeOffset ExpiresAt)> FileIds = new();

    /// <summary>One folder-creating walk per connector at a time, so parallel uploads do not create twin folders.</summary>
    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> FolderLocks = new();

    public GoogleDriveStorageProvider(StorageBindingResolver bindings, IStorageConnectorAccess connectors, IHttpClientFactory httpClientFactory)
        : base(bindings, connectors, httpClientFactory)
    {
    }

    public override string Code => StorageProviderNames.GoogleDrive;

    public override async Task<string> SaveAsync(Guid tenantId, StorageRef storage, string relativePath, Stream content, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var (folders, fileName) = Split(relativePath);
        var parentId = await EnsureFolderAsync(context, folders, create: true, cancellationToken)
            ?? throw new InvalidOperationException("Google Drive folder could not be created.");
        var existingId = await FindChildAsync(context, parentId, fileName, folder: false, cancellationToken);

        var body = await EnsureSeekableAsync(content, cancellationToken);
        var start = body.Position;
        try
        {
            // Resumable upload: one session request with the metadata, then the bytes.
            string sessionUrl;
            using (var response = await SendAsync(context, () =>
                   {
                       var request = existingId == null
                           ? new HttpRequestMessage(HttpMethod.Post, $"{UploadBase}/files?uploadType=resumable&fields=id")
                           {
                               Content = Json(new { name = fileName, parents = new[] { parentId } })
                           }
                           : new HttpRequestMessage(HttpMethod.Patch, $"{UploadBase}/files/{existingId}?uploadType=resumable&fields=id")
                           {
                               Content = Json(new { })
                           };
                       request.Headers.Add("X-Upload-Content-Type", CloudPaths.ContentTypeFor(fileName));
                       request.Headers.Add("X-Upload-Content-Length", (body.Length - start).ToString());
                       return request;
                   }, cancellationToken))
            {
                await EnsureSuccessAsync(response, context, "upload", relativePath, cancellationToken);
                sessionUrl = response.Headers.Location?.ToString()
                    ?? throw new InvalidOperationException("Google Drive did not return an upload session.");
            }

            using var upload = await SendAsync(context, () =>
            {
                body.Position = start;
                var streamContent = new StreamContent(new NonDisposingStream(body), 1024 * 1024);
                streamContent.Headers.ContentType = new MediaTypeHeaderValue(CloudPaths.ContentTypeFor(fileName));
                streamContent.Headers.ContentLength = body.Length - start;
                return new HttpRequestMessage(HttpMethod.Put, sessionUrl) { Content = streamContent };
            }, cancellationToken);
            await EnsureSuccessAsync(upload, context, "upload", relativePath, cancellationToken);

            using var doc = JsonDocument.Parse(await upload.Content.ReadAsStringAsync(cancellationToken));
            var id = doc.RootElement.GetProperty("id").GetString()!;
            FileIds[FileKey(context, relativePath)] = (id, DateTimeOffset.UtcNow.AddMinutes(30));
        }
        finally
        {
            if (!ReferenceEquals(body, content))
                await body.DisposeAsync();
        }

        return relativePath.Replace('\\', '/');
    }

    protected override async Task<long> GetSizeAsync(CloudContext context, string relativePath, CancellationToken cancellationToken)
    {
        var id = await RequireFileIdAsync(context, relativePath, cancellationToken);
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get, $"{ApiBase}/files/{id}?fields=size"), cancellationToken);
        await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        return doc.RootElement.TryGetProperty("size", out var size) && long.TryParse(size.GetString(), out var n) ? n : 0;
    }

    public override async Task<byte[]> ReadRangeAsync(Guid tenantId, StorageRef storage, string relativePath, long offset, int length, CancellationToken cancellationToken) =>
        await ReadRangeCoreAsync(await GetContextAsync(storage, cancellationToken), relativePath, offset, length, cancellationToken);

    protected override async Task<byte[]> ReadRangeCoreAsync(CloudContext context, string relativePath, long offset, int length, CancellationToken cancellationToken)
    {
        if (length <= 0)
            return [];
        var id = await RequireFileIdAsync(context, relativePath, cancellationToken);
        using var response = await SendAsync(context, () =>
        {
            var request = new HttpRequestMessage(HttpMethod.Get, $"{ApiBase}/files/{id}?alt=media");
            request.Headers.Range = new RangeHeaderValue(offset, offset + length - 1);
            return request;
        }, cancellationToken);
        if (response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
            return [];
        if (response.StatusCode == HttpStatusCode.NotFound)
            FileIds.TryRemove(FileKey(context, relativePath), out _);
        await EnsureSuccessAsync(response, context, "read", relativePath, cancellationToken);
        return await response.Content.ReadAsByteArrayAsync(cancellationToken);
    }

    public override async Task DeleteAsync(Guid tenantId, StorageRef storage, string relativePath, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            return;
        var context = await GetContextAsync(storage, cancellationToken);
        var id = await FindFileIdAsync(context, relativePath, cancellationToken);
        FileIds.TryRemove(FileKey(context, relativePath), out _);
        if (id == null)
            return;

        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Patch, $"{ApiBase}/files/{id}")
        {
            Content = Json(new { trashed = true })
        }, cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return;
        await EnsureSuccessAsync(response, context, "delete", relativePath, cancellationToken);
    }

    /// <summary>Server-side files.copy into the destination folder; an existing file of that name is replaced.</summary>
    public override async Task<string> CopyAsync(Guid tenantId, StorageRef storage, string sourceRelativePath, string destinationRelativePath, CancellationToken cancellationToken)
    {
        var context = await GetContextAsync(storage, cancellationToken);
        var sourceId = await RequireFileIdAsync(context, sourceRelativePath, cancellationToken);
        var (folders, fileName) = Split(destinationRelativePath);
        var parentId = await EnsureFolderAsync(context, folders, create: true, cancellationToken)
            ?? throw new InvalidOperationException("Google Drive folder could not be created.");

        var replaced = await FindChildAsync(context, parentId, fileName, folder: false, cancellationToken);
        if (replaced != null && replaced != sourceId)
            await DeleteAsync(tenantId, storage, destinationRelativePath, cancellationToken);

        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Post, $"{ApiBase}/files/{sourceId}/copy?fields=id")
        {
            Content = Json(new { name = fileName, parents = new[] { parentId } })
        }, cancellationToken);
        await EnsureSuccessAsync(response, context, "copy", sourceRelativePath, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        FileIds[FileKey(context, destinationRelativePath)] = (doc.RootElement.GetProperty("id").GetString()!, DateTimeOffset.UtcNow.AddMinutes(30));
        return destinationRelativePath.Replace('\\', '/').TrimStart('/');
    }

    private async Task<string> RequireFileIdAsync(CloudContext context, string relativePath, CancellationToken cancellationToken) =>
        await FindFileIdAsync(context, relativePath, cancellationToken)
        ?? throw new FileNotFoundException("This file was removed from Google Drive.", relativePath);

    private async Task<string?> FindFileIdAsync(CloudContext context, string relativePath, CancellationToken cancellationToken)
    {
        var key = FileKey(context, relativePath);
        if (FileIds.TryGetValue(key, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
            return cached.Id;

        var (folders, fileName) = Split(relativePath);
        var parentId = await EnsureFolderAsync(context, folders, create: false, cancellationToken);
        if (parentId == null)
            return null;
        var id = await FindChildAsync(context, parentId, fileName, folder: false, cancellationToken);
        if (id != null)
            FileIds[key] = (id, DateTimeOffset.UtcNow.AddMinutes(30));
        return id;
    }

    /// <summary>
    /// Folder id for the logical folder path (root folder first); null when missing and not creating. A walk that
    /// used cached ids is checked against Drive: a folder trashed since (an emptied folder removed by
    /// <see cref="DeleteFolderIfEmptyAsync"/>, here or on another server) drops the cache and the walk runs again,
    /// so no file is written into, or looked up in, a trashed folder.
    /// </summary>
    private async Task<string?> EnsureFolderAsync(CloudContext context, IReadOnlyList<string> folders, bool create, CancellationToken cancellationToken)
    {
        var gate = FolderLocks.GetOrAdd(context.ConnectorId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            var (id, usedCache) = await WalkFoldersAsync(context, folders, create, useCache: true, cancellationToken);
            if (!usedCache || (id != null && await IsLiveFolderAsync(context, id, cancellationToken)))
                return id;

            ForgetFolders(context);
            return (await WalkFoldersAsync(context, folders, create, useCache: false, cancellationToken)).Id;
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>One folder-by-folder walk; the caller holds the connector's folder lock.</summary>
    private async Task<(string? Id, bool UsedCache)> WalkFoldersAsync(
        CloudContext context, IReadOnlyList<string> folders, bool create, bool useCache, CancellationToken cancellationToken)
    {
        var parent = await GetRootFolderAsync(context, create, cancellationToken);
        if (parent == null)
            return (null, false);

        var usedCache = false;
        var walked = new List<string>();
        foreach (var name in folders)
        {
            walked.Add(name);
            var key = FolderKey(context, string.Join('/', walked));
            if (useCache && FolderIds.TryGetValue(key, out var known))
            {
                usedCache = true;
                parent = known;
                continue;
            }

            var id = await FindChildAsync(context, parent, name, folder: true, cancellationToken);
            if (id == null)
            {
                if (!create)
                    return (null, usedCache);
                id = await CreateFolderAsync(context, parent, name, cancellationToken);
            }

            FolderIds[key] = id;
            parent = id;
        }

        return (parent, usedCache);
    }

    /// <summary>False when the folder is gone or in the trash (also when an ancestor is: Drive reports it as trashed).</summary>
    private async Task<bool> IsLiveFolderAsync(CloudContext context, string folderId, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get,
            $"{ApiBase}/files/{Uri.EscapeDataString(folderId)}?fields=trashed"), cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return false;
        await EnsureSuccessAsync(response, context, "lookup", folderId, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        return !(doc.RootElement.TryGetProperty("trashed", out var trashed) && trashed.ValueKind == JsonValueKind.True);
    }

    /// <summary>Drops this binding's cached folder ids below the root (root ids stay: they are never removed here).</summary>
    private static void ForgetFolders(CloudContext context)
    {
        var prefix = FolderKey(context, string.Empty);
        foreach (var key in FolderIds.Keys)
        {
            if (key.StartsWith(prefix, StringComparison.Ordinal) && !key.StartsWith(prefix + "\u0000root:", StringComparison.Ordinal))
                FolderIds.TryRemove(key, out _);
        }
    }

    /// <summary>
    /// Moves the folder to the Drive trash when it has no children (files or folders). Runs under the connector's
    /// folder lock, so an upload on this server cannot create a file in it at the same moment.
    /// </summary>
    public override async Task<bool> DeleteFolderIfEmptyAsync(Guid tenantId, StorageRef storage, string folderRelativePath, CancellationToken cancellationToken)
    {
        var folders = CloudPaths.Segments(folderRelativePath);
        if (folders.Length == 0)
            return false;

        var context = await GetContextAsync(storage, cancellationToken);
        var gate = FolderLocks.GetOrAdd(context.ConnectorId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            // Fresh walk: a cached id may point at a folder that is already gone.
            var (id, _) = await WalkFoldersAsync(context, folders, create: false, useCache: false, cancellationToken);
            if (id == null)
                return true;

            var q = $"'{Escape(id)}' in parents and trashed = false";
            using (var list = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get,
                       $"{ApiBase}/files?q={Uri.EscapeDataString(q)}&fields=files(id)&pageSize=1&spaces=drive"), cancellationToken))
            {
                await EnsureSuccessAsync(list, context, "lookup", folderRelativePath, cancellationToken);
                using var doc = JsonDocument.Parse(await list.Content.ReadAsStringAsync(cancellationToken));
                if (doc.RootElement.GetProperty("files").GetArrayLength() > 0)
                    return false;
            }

            ForgetFolders(context);
            using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Patch, $"{ApiBase}/files/{Uri.EscapeDataString(id)}")
            {
                Content = Json(new { trashed = true })
            }, cancellationToken);
            if (response.StatusCode == HttpStatusCode.NotFound)
                return true;
            await EnsureSuccessAsync(response, context, "delete", folderRelativePath, cancellationToken);
            return true;
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<string?> GetRootFolderAsync(CloudContext context, bool create, CancellationToken cancellationToken)
    {
        // Start at the connector's configured folder, else My Drive. The binding RootPath is a path under it, one
        // folder per segment (e.g. "EZOFIS/Acme Ltd": the tenant's own folder); without one, "EZOFIS" under My Drive.
        var configured = CloudPaths.Setting(context, "rootFolderId")?.Trim();
        var segments = CloudPaths.Segments(context.Binding.RootPath);
        if (segments.Length == 0)
        {
            if (!string.IsNullOrEmpty(configured))
                return configured;
            segments = [CloudPaths.DefaultRoot];
        }

        var parent = string.IsNullOrEmpty(configured) ? "root" : configured;
        var walked = new List<string>();
        foreach (var name in segments)
        {
            walked.Add(name);
            var key = FolderKey(context, "\u0000root:" + parent + ":" + string.Join('/', walked));
            if (!FolderIds.TryGetValue(key, out var id))
            {
                id = await FindChildAsync(context, parent, name, folder: true, cancellationToken);
                if (id == null)
                {
                    if (!create)
                        return null;
                    id = await CreateFolderAsync(context, parent, name, cancellationToken);
                }

                FolderIds[key] = id;
            }

            parent = id;
        }

        return parent;
    }

    private async Task<string?> FindChildAsync(CloudContext context, string parentId, string name, bool folder, CancellationToken cancellationToken)
    {
        var q = $"'{Escape(parentId)}' in parents and name = '{Escape(name)}' and trashed = false and mimeType "
            + (folder ? $"= '{FolderMime}'" : $"!= '{FolderMime}'");
        var url = $"{ApiBase}/files?q={Uri.EscapeDataString(q)}&fields=files(id)&pageSize=10&spaces=drive&orderBy=createdTime";
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Get, url), cancellationToken);
        await EnsureSuccessAsync(response, context, "lookup", name, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        var files = doc.RootElement.GetProperty("files");
        return files.GetArrayLength() == 0 ? null : files[0].GetProperty("id").GetString();
    }

    private async Task<string> CreateFolderAsync(CloudContext context, string parentId, string name, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(context, () => new HttpRequestMessage(HttpMethod.Post, $"{ApiBase}/files?fields=id")
        {
            Content = Json(new { name, mimeType = FolderMime, parents = new[] { parentId } })
        }, cancellationToken);
        await EnsureSuccessAsync(response, context, "create folder", name, cancellationToken);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        return doc.RootElement.GetProperty("id").GetString()!;
    }

    internal static (IReadOnlyList<string> Folders, string FileName) Split(string relativePath)
    {
        var segments = CloudPaths.Segments(relativePath);
        if (segments.Length == 0)
            throw new ArgumentException("A file path is required.", nameof(relativePath));
        return (segments[..^1], segments[^1]);
    }

    /// <summary>Drive query string literal: backslash and single quote escaped.</summary>
    internal static string Escape(string value) => value.Replace("\\", "\\\\").Replace("'", "\\'");

    private static string FolderKey(CloudContext context, string path) => $"{context.ConnectorId:N}|{context.Binding.Id:N}|d|{path}";
    private static string FileKey(CloudContext context, string path) => $"{context.ConnectorId:N}|{context.Binding.Id:N}|f|{path.Replace('\\', '/').Trim('/')}";

    private static StringContent Json(object value) =>
        new(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json");
}
