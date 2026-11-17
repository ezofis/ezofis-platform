using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>
/// Stage option "Convert attachments to PDF". When a step with the option on is completed, each
/// Word attachment on the request (its latest version) is converted to PDF through the document
/// viewer (Collabora) and added as a new attachment in the same folder, so it is the latest one
/// in the Attachments list. A file is skipped when a PDF of it was already added after its
/// latest edit, so acting on the step twice doesn't add duplicates.
/// </summary>
public sealed class WorkflowAttachmentPdfConversionService : IWorkflowAttachmentPdfConversionService
{
    private static readonly HashSet<string> WordExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".docx", ".doc", ".odt", ".rtf"
    };

    private static readonly Regex VersionSuffix = new(@"_v\d+$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex ItemsTableName = new(@"^items_[a-f0-9]{8}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantProvider _tenantProvider;
    private readonly IWorkflowJsonStorageService _jsonStorage;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryItemQueryService _itemQuery;
    private readonly IRepositoryArchiveFileUploadService _archiveUpload;
    private readonly RepositoryWorkflowAttachService _workflowAttach;
    private readonly IWorkflowProcessAddonService _processAddon;
    private readonly IRepositoryItemActivityService _itemActivity;
    private readonly IViewerUploadClient _viewer;
    private readonly ILogger<WorkflowAttachmentPdfConversionService> _logger;

    public WorkflowAttachmentPdfConversionService(
        ITenantConnectionProvider connectionProvider,
        ITenantProvider tenantProvider,
        IWorkflowJsonStorageService jsonStorage,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryItemQueryService itemQuery,
        IRepositoryArchiveFileUploadService archiveUpload,
        RepositoryWorkflowAttachService workflowAttach,
        IWorkflowProcessAddonService processAddon,
        IRepositoryItemActivityService itemActivity,
        IViewerUploadClient viewer,
        ILogger<WorkflowAttachmentPdfConversionService> logger)
    {
        _connectionProvider = connectionProvider;
        _tenantProvider = tenantProvider;
        _jsonStorage = jsonStorage;
        _provisioner = provisioner;
        _itemQuery = itemQuery;
        _archiveUpload = archiveUpload;
        _workflowAttach = workflowAttach;
        _processAddon = processAddon;
        _itemActivity = itemActivity;
        _viewer = viewer;
        _logger = logger;
    }

    public async Task<int> ConvertOnStepCompleteAsync(
        Guid workflowId,
        Guid instanceId,
        string? activityId,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(activityId)
            || !await IsEnabledForStepAsync(workflowId, activityId, cancellationToken))
            return 0;

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null)
            return 0;

        var rows = await LoadAttachmentsAsync(workflowId, instanceId, tenantId.Value, cancellationToken);
        var added = 0;

        // One document = same folder + same name without the _vN suffix; convert its latest version.
        var documents = rows
            .Where(r => WordExtensions.Contains(Path.GetExtension(r.FileName)))
            .GroupBy(r => (r.RepositoryId, r.FolderId, Base: BaseFileName(r.FileName).ToLowerInvariant()));

        foreach (var document in documents)
        {
            var latest = document.OrderByDescending(r => r.Version).ThenByDescending(r => r.CreatedAt).First();
            var pdfName = Path.GetFileNameWithoutExtension(BaseFileName(latest.FileName)) + ".pdf";

            var alreadyConverted = rows.Any(r =>
                r.RepositoryId == latest.RepositoryId
                && r.FolderId == latest.FolderId
                && string.Equals(BaseFileName(r.FileName), pdfName, StringComparison.OrdinalIgnoreCase)
                && r.CreatedAt >= latest.CreatedAt);
            if (alreadyConverted)
                continue;

            try
            {
                if (await ConvertOneAsync(tenantId.Value, workflowId, instanceId, latest, pdfName, userId, cancellationToken))
                    added++;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // One file must never stop the step from moving on.
                _logger.LogWarning(ex, "Converting attachment {AttachmentId} ({FileName}) to PDF failed.", latest.AttachmentId, latest.FileName);
            }
        }

        if (added > 0)
            _logger.LogInformation("Converted {Count} Word attachment(s) to PDF for instance {InstanceId}.", added, instanceId);
        return added;
    }

    private async Task<bool> ConvertOneAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        AttachmentRow source,
        string pdfName,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var file = await _itemQuery.OpenItemFileAsync(source.RepositoryId, tenantId, source.ItemId, cancellationToken);
        if (file == null)
        {
            _logger.LogWarning("Attachment {AttachmentId}: file not found, not converted.", source.AttachmentId);
            return false;
        }

        ViewerConvertReply reply;
        await using (file.Stream)
            reply = await _viewer.ConvertToPdfAsync(file.Stream, source.FileName, cancellationToken);

        if (reply.Status != 200 || reply.Pdf is not { Length: > 0 } pdf)
        {
            _logger.LogWarning("Attachment {AttachmentId}: PDF conversion failed ({Status}) {Error}", source.AttachmentId, reply.Status, reply.Error);
            return false;
        }

        // Same folder fields as the Word file, so the PDF is filed next to it.
        var repository = await _provisioner.GetRepositoryAsync(source.RepositoryId, tenantId, cancellationToken);
        var item = await _itemQuery.GetItemAsync(source.RepositoryId, tenantId, source.ItemId, cancellationToken);
        var metadataJson = repository != null && item != null
            ? WorkflowAttachmentEditService.BuildMetadataJson(repository.Fields, item.Fields)
            : null;

        await using var pdfStream = new MemoryStream(pdf);
        var upload = await _archiveUpload.UploadItemAsync(
            source.RepositoryId,
            tenantId,
            new RepositoryUploadItemRequest(
                pdfStream,
                pdfName,
                "application/pdf",
                StorageProviderCode: item?.StorageProviderCode,
                FileSize: pdf.Length,
                Metadata: metadataJson,
                AllowIncompleteFolderMetadata: true),
            userId,
            cancellationToken);

        await _workflowAttach.AttachAsync(
            workflowId,
            instanceId,
            transactionId: null,
            source.RepositoryId,
            upload.ItemId,
            upload.FileName,
            upload.FilePath,
            pdf.Length,
            "application/pdf",
            userId,
            cancellationToken: cancellationToken,
            formJsonId: source.FormJsonId);

        await _processAddon.InsertAsync(
            workflowId, instanceId, source.RepositoryId, upload.ItemId, upload.FileName, null, userId, cancellationToken);

        await _itemActivity.LinkItemToWorkflowInstanceAsync(
            source.RepositoryId, tenantId, upload.ItemId, instanceId, userId, cancellationToken);

        try
        {
            await _itemActivity.RecordTimelineEventAsync(
                source.RepositoryId,
                tenantId,
                upload.ItemId,
                "converted",
                "Converted to PDF",
                $"Created from {source.FileName} when the request moved on.",
                "System",
                null,
                userId,
                userId,
                cancellationToken);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Timeline event not recorded for converted PDF {ItemId}.", upload.ItemId);
        }

        return true;
    }

    private async Task<bool> IsEnabledForStepAsync(Guid workflowId, string activityId, CancellationToken cancellationToken)
    {
        var json = await _jsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        if (string.IsNullOrWhiteSpace(json))
            return false;

        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("workflowJson", out var wrapped)
                && wrapped.ValueKind == JsonValueKind.Object)
                root = wrapped;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("blocks", out var blocks)
                || blocks.ValueKind != JsonValueKind.Array)
                return false;

            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object
                    || !block.TryGetProperty("id", out var id)
                    || !string.Equals(id.GetString(), activityId, StringComparison.OrdinalIgnoreCase))
                    continue;
                return block.TryGetProperty("settings", out var settings)
                    && settings.ValueKind == JsonValueKind.Object
                    && settings.TryGetProperty("convertAttachmentsToPdf", out var flag)
                    && flag.ValueKind == JsonValueKind.True;
            }
        }
        catch (JsonException ex)
        {
            _logger.LogWarning(ex, "Workflow {WorkflowId} JSON could not be read for attachment PDF conversion.", workflowId);
        }

        return false;
    }

    private async Task<List<AttachmentRow>> LoadAttachmentsAsync(
        Guid workflowId,
        Guid instanceId,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var suffix = workflowId.ToString("N")[..8];
        var result = new List<AttachmentRow>();

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var repositoryIds = new List<Guid>();
        await using (var cmd = new NpgsqlCommand($"""
            SELECT DISTINCT repository_id
            FROM workflow.workflow_attachments_{suffix}
            WHERE workflow_instance_id = @InstanceId AND is_deleted = false
              AND repository_id IS NOT NULL AND item_id IS NOT NULL;
            """, connection))
        {
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                repositoryIds.Add(reader.GetGuid(0));
        }

        foreach (var repositoryId in repositoryIds)
        {
            var repository = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
            if (repository == null || !ItemsTableName.IsMatch(repository.ItemsTableName ?? string.Empty))
                continue;

            await using var cmd = new NpgsqlCommand($"""
                SELECT a.id, a.item_id, a.form_json_id, a.created_at_utc, i.file_name, i.file_version, i.folder_id
                FROM workflow.workflow_attachments_{suffix} a
                JOIN repository.{repository.ItemsTableName} i ON i.id = a.item_id
                WHERE a.workflow_instance_id = @InstanceId
                  AND a.repository_id = @RepositoryId
                  AND a.is_deleted = false
                  AND i.is_deleted = false;
                """, connection);
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                result.Add(new AttachmentRow(
                    reader.GetGuid(0),
                    repositoryId,
                    reader.GetGuid(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? DateTime.MinValue : reader.GetDateTime(3),
                    reader.IsDBNull(4) ? string.Empty : reader.GetString(4),
                    reader.IsDBNull(5) ? 1 : Convert.ToInt32(reader.GetValue(5), CultureInfo.InvariantCulture),
                    reader.IsDBNull(6) ? null : reader.GetGuid(6)));
            }
        }

        return result;
    }

    /// <summary>"REQ-1_v2.docx" → "REQ-1.docx" (the repository's versioning rule).</summary>
    private static string BaseFileName(string fileName)
    {
        var name = Path.GetFileName(fileName.Trim());
        var ext = Path.GetExtension(name);
        return VersionSuffix.Replace(Path.GetFileNameWithoutExtension(name), string.Empty) + ext;
    }

    private sealed record AttachmentRow(
        Guid AttachmentId,
        Guid RepositoryId,
        Guid ItemId,
        string? FormJsonId,
        DateTime CreatedAt,
        string FileName,
        int Version,
        Guid? FolderId);
}
