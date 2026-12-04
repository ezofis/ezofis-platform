using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services.Files;

/// <summary>The file a download link points at, as the API checked it.</summary>
public sealed record DownloadTarget(string Kind, Guid RepositoryId, Guid ItemId, Guid? WorkflowId, Guid? InstanceId, string Ref);

/// <summary>A file opened for a download link.</summary>
public sealed record DownloadContent(Stream Stream, string FileName, string ContentType, long? Length);

/// <summary>
/// Access checks and file reads behind download links, so <see cref="DownloadLinkService"/> can be tested without the
/// repository and workflow modules.
/// </summary>
public interface IDownloadTargets
{
    /// <summary>Checks the person may download the target (the same rules as the web app's file routes) and names its file.</summary>
    Task<(DownloadTarget? Target, string? FileName, long? Size, string? ContentType, string? VersionTag, FilesOutcome? Error)> ResolveAsync(
        FilesCaller caller, string kind, JsonElement target, CancellationToken ct);

    /// <summary>The target's file now, with its version tag; null when it is gone.</summary>
    Task<(DownloadContent? Content, string? VersionTag)> OpenAsync(Guid tenantId, DownloadTarget target, CancellationToken ct);

    /// <summary>"Downloaded via MCP" on the document's timeline (best effort).</summary>
    Task RecordUseAsync(Guid tenantId, Guid userId, DownloadTarget target, string? via, CancellationToken ct);
}

/// <summary>
/// Download links (design 7.4, 9.4): <c>POST /api/files/download-links</c> checks access through the target's own read rules
/// and answers a signed URL (<c>GET /api/files/d/{token}</c>) that works for 15 minutes, is bound to the person, the
/// organization and the file version it was made for, and writes a usage row and a timeline event on every use.
/// </summary>
public sealed class DownloadLinkService
{
    public static readonly IReadOnlyList<string> Kinds = ["document", "request_attachment"];

    /// <summary>Kinds of design 7.4 that later slices add (sign, connectors, mail, reports, staged index files).</summary>
    public static readonly IReadOnlyList<string> LaterKinds =
        ["sign_request", "connector_file", "mail_attachment", "email_eml", "quickbooks_pdf", "staged_file", "report_export"];

    private readonly IDownloadTargets _targets;
    private readonly IUploadSessionStore _store;
    private readonly FileLinkTokens _tokens;
    private readonly ITenantConnectionStringResolver _tenants;
    private readonly IOptionsMonitor<FilesOptions> _options;
    private readonly TimeProvider _clock;
    private readonly ILogger<DownloadLinkService> _logger;

    public DownloadLinkService(
        IDownloadTargets targets,
        IUploadSessionStore store,
        FileLinkTokens tokens,
        ITenantConnectionStringResolver tenants,
        IOptionsMonitor<FilesOptions> options,
        ILogger<DownloadLinkService> logger,
        TimeProvider? clock = null)
    {
        _targets = targets;
        _store = store;
        _tokens = tokens;
        _tenants = tenants;
        _options = options;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    /// <summary><c>POST /api/files/download-links</c>.</summary>
    public async Task<FilesOutcome> CreateAsync(FilesCaller caller, DownloadLinkRequest request, string publicBase, CancellationToken ct)
    {
        if (request.Target is not { ValueKind: JsonValueKind.Object } target
            || !target.TryGetProperty("kind", out var kindEl) || kindEl.ValueKind != JsonValueKind.String)
            return FilesOutcome.Invalid($"target is required: an object with kind ({string.Join(", ", Kinds)}) and its ids.");
        var kind = kindEl.GetString()!;
        if (LaterKinds.Contains(kind, StringComparer.Ordinal))
            return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "target_not_supported",
                $"Download links for {kind} are not available yet. Supported: {string.Join(", ", Kinds)}.");
        if (!Kinds.Contains(kind, StringComparer.Ordinal))
            return FilesOutcome.Invalid($"target.kind must be one of: {string.Join(", ", Kinds)}.");

        var (resolved, fileName, size, contentType, versionTag, error) = await _targets.ResolveAsync(caller, kind, target, ct);
        if (error is not null)
            return error;
        if (resolved is null)
            return FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "No such file.");

        var expires = _clock.GetUtcNow().AddMinutes(Math.Clamp(_options.CurrentValue.DownloadMinutes, 1, 60));
        var token = _tokens.CreateDownload(new DownloadToken(
            caller.TenantId, Guid.NewGuid(), caller.UserId, resolved.Kind, resolved.RepositoryId, resolved.ItemId,
            resolved.WorkflowId, resolved.InstanceId, null, versionTag, expires, ViaMcp: caller.Via is not null));
        var url = $"{publicBase.TrimEnd('/')}/api/files/d/{token}";
        _logger.LogInformation("Download link for {Kind} {Ref} made {Via}", resolved.Kind, resolved.Ref, caller.Via);
        return FilesOutcome.Ok(new Dictionary<string, object?>
        {
            ["url"] = url,
            ["method"] = "GET",
            ["expires_at"] = expires.UtcDateTime,
            ["file_name"] = fileName,
            ["size"] = size,
            ["content_type"] = contentType,
            ["target"] = kind,
        });
    }

    /// <summary>
    /// <c>GET /api/files/d/{token}</c> (no key: the token is the authorization). Null content with an outcome when the link is
    /// not valid, expired, or the file changed since the link was made.
    /// </summary>
    public async Task<(DownloadContent? Content, FilesOutcome? Error)> OpenAsync(string token, CancellationToken ct)
    {
        var invalid = FilesOutcome.Error(StatusCodes.Status404NotFound, "link_invalid", "This download link is not valid or has expired. Ask for a new one.");
        if (!_tokens.TryReadDownload(token, out var t) || t is null || t.RepositoryId is not { } repositoryId || t.ItemId is not { } itemId)
            return (null, invalid);

        var connection = await _tenants.GetConnectionStringAsync(t.TenantId, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return (null, invalid);

        var via = t.ViaMcp ? "made via MCP" : null;
        var target = new DownloadTarget(t.Kind, repositoryId, itemId, t.WorkflowId, t.InstanceId, $"{repositoryId:D}/{itemId:D}");
        var (content, versionTag) = await _targets.OpenAsync(t.TenantId, target, ct);
        if (content is null)
            return (null, FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "The file is no longer there."));
        if (t.VersionTag is not null && !string.Equals(versionTag, t.VersionTag, StringComparison.Ordinal))
        {
            await content.Stream.DisposeAsync();
            return (null, FilesOutcome.Error(StatusCodes.Status410Gone, "file_changed", "The file changed after this link was made. Ask for a new link."));
        }

        try
        {
            await _store.EnsureSchemaAsync(t.TenantId, connection, ct);
            await _store.RecordDownloadAsync(connection,
                new DownloadLinkUse(t.LinkId, t.UserId, t.Kind, target.Ref, content.FileName, via, _clock.GetUtcNow().UtcDateTime), ct);
            await _targets.RecordUseAsync(t.TenantId, t.UserId, target, via, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The download itself is fine; the log is best effort like the web viewer's timeline events.
            _logger.LogWarning(ex, "Download link use was not recorded for {Ref}.", target.Ref);
        }

        return (content, null);
    }

    /// <summary>A short tag for a file version (from its stored path), so tokens carry no storage paths.</summary>
    public static string VersionTagOf(string? filePath, int? fileSize) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{filePath}|{fileSize}")))[..16].ToLowerInvariant();
}

/// <summary><see cref="IDownloadTargets"/> on the repository and workflow modules.</summary>
public sealed class DownloadTargets : IDownloadTargets
{
    private readonly IServiceProvider _services;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _tenants;

    public DownloadTargets(IServiceProvider services, ITenantConnectionProvider connectionProvider, ITenantConnectionStringResolver tenants)
    {
        _services = services;
        _connectionProvider = connectionProvider;
        _tenants = tenants;
    }

    public async Task<(DownloadTarget? Target, string? FileName, long? Size, string? ContentType, string? VersionTag, FilesOutcome? Error)> ResolveAsync(
        FilesCaller caller, string kind, JsonElement target, CancellationToken ct)
    {
        var items = _services.GetRequiredService<IRepositoryItemQueryService>();
        if (kind == "document")
        {
            if (!TryGuid(target, "repository_id", out var repositoryId) || !TryGuid(target, "item_id", out var itemId))
                return Fail(FilesOutcome.Invalid("target.repository_id and target.item_id are required."));
            if (target.TryGetProperty("version", out var version) && version.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined))
                return Fail(FilesOutcome.Invalid("Each version is its own item: pass the item_id of that version (doc_versions lists them)."));

            if (!caller.IsAdmin && !await _services.GetRequiredService<IRepositorySecurityService>().CanAccessRepositoryAsync(
                    repositoryId, caller.TenantId, caller.UserId, isAdmin: false, RepositorySecurityPermissions.Download, ct))
                return Fail(FilesOutcome.Forbidden("You may not download files from this repository."));

            var item = await items.GetItemAsync(repositoryId, caller.TenantId, itemId, ct);
            if (item is null || string.IsNullOrWhiteSpace(item.FilePath))
                return Fail(FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "No such document, or it has no file."));
            return (new DownloadTarget(kind, repositoryId, itemId, null, null, $"{repositoryId:D}/{itemId:D}"),
                item.FileName, item.FileSize, ContentTypeOf(item.FileName), DownloadLinkService.VersionTagOf(item.FilePath, item.FileSize), null);
        }

        // request_attachment: the request decides, as on the request page (WorkflowAttachmentFileAccess).
        if (!TryGuid(target, "workflow_id", out var workflowId) || !TryGuid(target, "request_id", out var instanceId)
            || !TryGuid(target, "attachment_id", out var attachmentId))
            return Fail(FilesOutcome.Invalid("target.workflow_id, target.request_id and target.attachment_id are required."));

        var tables = _services.GetRequiredService<IDynamicTableRepository>();
        IReadOnlyList<WorkflowAttachmentRowDto> rows;
        try
        {
            rows = await tables.GetAttachmentsAsync(workflowId, instanceId, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return Fail(FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "No such request attachment."));
        }

        var row = rows.FirstOrDefault(r => r.Id == attachmentId && r.WorkflowInstanceId == instanceId);
        if (row?.ItemId is not { } attItem || row.RepositoryId is not { } attRepo)
            return Fail(FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "No such request attachment, or it has no stored file."));

        var allowed = caller.IsAdmin || await WorkflowAttachmentFileAccess.CanOpenAsync(
            _services.GetRequiredService<IWorkflowSecurityService>(), _ => Task.FromResult(rows), caller.UserId, workflowId, instanceId, attRepo, attItem, ct);
        if (!allowed)
            return Fail(FilesOutcome.Forbidden("You may not open this request's attachments."));

        var detail = await items.GetItemAsync(attRepo, caller.TenantId, attItem, ct);
        if (detail is null)
            return Fail(FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", "The attachment's file is no longer there."));
        return (new DownloadTarget(kind, attRepo, attItem, workflowId, instanceId, $"{attRepo:D}/{attItem:D}"),
            detail.FileName ?? row.FileName, detail.FileSize ?? row.FileSize, row.ContentType ?? ContentTypeOf(detail.FileName),
            DownloadLinkService.VersionTagOf(detail.FilePath, detail.FileSize), null);
    }

    public async Task<(DownloadContent? Content, string? VersionTag)> OpenAsync(Guid tenantId, DownloadTarget target, CancellationToken ct)
    {
        // A file the platform made for one person (N-17): it waits in the upload staging area, not in a repository.
        if (target.Kind == PdfGenerationService.LinkKind)
        {
            try
            {
                var stream = await _services.GetRequiredService<IUploadStagingStorage>()
                    .OpenReadAsync(tenantId, PdfGenerationService.PathOf(target.ItemId), ct);
                return (new DownloadContent(stream, "document.pdf", "application/pdf", stream.CanSeek ? stream.Length : null), null);
            }
            catch (Exception ex) when (ex is IOException or Azure.RequestFailedException)
            {
                return (null, null);
            }
        }

        await UseTenantAsync(tenantId, ct);
        var items = _services.GetRequiredService<IRepositoryItemQueryService>();
        var item = await items.GetItemAsync(target.RepositoryId, tenantId, target.ItemId, ct);
        if (item is null)
            return (null, null);
        try
        {
            var file = await items.OpenItemFileAsync(target.RepositoryId, tenantId, target.ItemId, ct);
            return file is null
                ? (null, null)
                : (new DownloadContent(file.Stream, file.FileName, file.ContentType, file.Length), DownloadLinkService.VersionTagOf(item.FilePath, item.FileSize));
        }
        catch (FileNotFoundException)
        {
            return (null, null);
        }
    }

    public async Task RecordUseAsync(Guid tenantId, Guid userId, DownloadTarget target, string? via, CancellationToken ct)
    {
        if (target.Kind == PdfGenerationService.LinkKind)
            return; // Not a document: there is no timeline. The download itself is still recorded.

        await _services.GetRequiredService<IRepositoryItemActivityService>().RecordTimelineEventAsync(
            target.RepositoryId, tenantId, target.ItemId, "downloaded", "Document downloaded",
            via is null ? "Downloaded with a download link." : $"Downloaded with a download link {via}.",
            "User", null, userId, userId, ct);
    }

    private async Task UseTenantAsync(Guid tenantId, CancellationToken ct)
    {
        // Anonymous link requests have no tenant header: point the scoped tenant connection at the token's organization.
        var connection = await _tenants.GetConnectionStringAsync(tenantId, ct);
        if (!string.IsNullOrWhiteSpace(connection))
            _connectionProvider.SetConnectionString(connection);
    }

    private static (DownloadTarget?, string?, long?, string?, string?, FilesOutcome?) Fail(FilesOutcome error) => (null, null, null, null, null, error);

    private static string ContentTypeOf(string? fileName) =>
        new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider().TryGetContentType(fileName ?? "", out var t) ? t : "application/octet-stream";

    private static bool TryGuid(JsonElement target, string name, out Guid value)
    {
        value = Guid.Empty;
        return target.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && Guid.TryParse(v.GetString(), out value) && value != Guid.Empty;
    }
}
