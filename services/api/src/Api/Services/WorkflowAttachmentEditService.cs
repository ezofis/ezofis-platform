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
/// "Document Edit" on a ticket attachment (the V5 Attachments edit flow): who may edit a file,
/// and saving the edited file back. A save stores the file as the next version of the same
/// document (same folder and name) and adds it to the ticket as a new attachment row, so the
/// Attachments list shows every version (newest first). Only the latest version can be edited.
/// </summary>
public interface IWorkflowAttachmentEditService
{
    Task<WorkflowAttachmentEditAccess> GetEditAccessAsync(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        Guid userId,
        CancellationToken cancellationToken = default);

    Task<WorkflowAttachmentReplaceResult> ReplaceContentAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        Stream fileStream,
        string fileName,
        string? contentType,
        long fileSize,
        Guid? expectedItemId,
        Guid userId,
        CancellationToken cancellationToken = default);
}

public sealed record WorkflowAttachmentEditAccess(
    Guid AttachmentId,
    Guid RepositoryId,
    Guid ItemId,
    string FileName,
    bool CanEdit,
    string? Reason);

/// <summary><see cref="AttachmentId"/> is the new version's attachment row.</summary>
public sealed record WorkflowAttachmentReplaceResult(
    Guid AttachmentId,
    Guid PreviousAttachmentId,
    Guid RepositoryId,
    Guid PreviousItemId,
    Guid ItemId,
    string FileName,
    int FileVersion);

public enum WorkflowAttachmentEditError
{
    NotFound,
    Forbidden,
    Conflict,
    Invalid
}

public sealed class WorkflowAttachmentEditException : Exception
{
    public WorkflowAttachmentEditException(WorkflowAttachmentEditError error, string message)
        : base(message)
    {
        Error = error;
    }

    public WorkflowAttachmentEditError Error { get; }
}

public sealed partial class WorkflowAttachmentEditService : IWorkflowAttachmentEditService, IWorkflowAttachmentSignGate
{
    /// <summary>File types the Collabora editor opens for editing.</summary>
    private static readonly HashSet<string> EditableExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".docx", ".doc", ".odt", ".rtf",
        ".xlsx", ".xls", ".ods", ".csv",
        ".pptx", ".ppt", ".odp",
        ".pdf"
    };

    private const int ActionStatusOpen = 0;
    private const string EndStageType = "END";

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IWorkflowJsonStorageService _jsonStorage;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryItemQueryService _itemQuery;
    private readonly IRepositoryArchiveFileUploadService _archiveUpload;
    private readonly IRepositoryItemActivityService _itemActivity;
    private readonly RepositoryWorkflowAttachService _workflowAttach;
    private readonly IWorkflowProcessAddonService _processAddon;
    private readonly ITenantProvider _tenantProvider;
    private readonly IViewerUploadClient _viewer;
    private readonly ILogger<WorkflowAttachmentEditService> _logger;

    private static readonly Regex VersionSuffix = new(@"_v\d+$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex ItemsTableName = new(@"^items_[a-f0-9]{8}$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private const string NewerVersionMessage =
        "A newer version of this file was saved. Open the latest version to edit it.";

    public WorkflowAttachmentEditService(
        ITenantConnectionProvider connectionProvider,
        IWorkflowJsonStorageService jsonStorage,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryItemQueryService itemQuery,
        IRepositoryArchiveFileUploadService archiveUpload,
        IRepositoryItemActivityService itemActivity,
        RepositoryWorkflowAttachService workflowAttach,
        IWorkflowProcessAddonService processAddon,
        ITenantProvider tenantProvider,
        IViewerUploadClient viewer,
        ILogger<WorkflowAttachmentEditService> logger)
    {
        _viewer = viewer;
        _connectionProvider = connectionProvider;
        _jsonStorage = jsonStorage;
        _provisioner = provisioner;
        _itemQuery = itemQuery;
        _archiveUpload = archiveUpload;
        _itemActivity = itemActivity;
        _workflowAttach = workflowAttach;
        _processAddon = processAddon;
        _tenantProvider = tenantProvider;
        _logger = logger;
    }

    public async Task<WorkflowAttachmentEditAccess> GetEditAccessAsync(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        var attachment = await LoadAttachmentAsync(workflowId, instanceId, attachmentId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "Attachment not found.");

        var series = await LoadVersionSeriesAsync(workflowId, instanceId, attachment, cancellationToken);
        var reason = series.HasNewerVersion
            ? NewerVersionMessage
            : await FindDenyReasonAsync(workflowId, instanceId, attachment, series.OriginalUploader, userId, cancellationToken);
        return new WorkflowAttachmentEditAccess(
            attachment.Id,
            attachment.RepositoryId,
            attachment.ItemId,
            attachment.FileName,
            reason == null,
            reason);
    }

    public async Task<WorkflowAttachmentReplaceResult> ReplaceContentAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        Stream fileStream,
        string fileName,
        string? contentType,
        long fileSize,
        Guid? expectedItemId,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        var attachment = await LoadAttachmentAsync(workflowId, instanceId, attachmentId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "Attachment not found.");

        // A newer version means someone saved after this one was opened (or an old version
        // was opened): editing it would branch the document, so send the user to the latest.
        var series = await LoadVersionSeriesAsync(workflowId, instanceId, attachment, cancellationToken);
        if (series.HasNewerVersion
            || (expectedItemId is Guid expected && expected != Guid.Empty && expected != attachment.ItemId))
            throw new WorkflowAttachmentEditException(
                WorkflowAttachmentEditError.Conflict,
                "Someone else saved a newer version of this file after you opened it. Open the latest version to see their changes.");

        var denyReason = await FindDenyReasonAsync(
            workflowId, instanceId, attachment, series.OriginalUploader, userId, cancellationToken);
        if (denyReason != null)
            throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.Forbidden, denyReason);

        var originalExtension = Path.GetExtension(attachment.FileName);
        var uploadedExtension = Path.GetExtension(fileName ?? string.Empty);
        if (!string.IsNullOrEmpty(uploadedExtension)
            && !string.Equals(originalExtension, uploadedExtension, StringComparison.OrdinalIgnoreCase))
        {
            throw new WorkflowAttachmentEditException(
                WorkflowAttachmentEditError.Invalid,
                $"The edited file must stay a {originalExtension} file.");
        }

        var (_, item) = await LoadRepositoryItemAsync(tenantId, attachment, cancellationToken);
        var storedName = string.IsNullOrWhiteSpace(item.FileName) ? attachment.FileName : item.FileName!;
        var resolvedContentType = string.IsNullOrWhiteSpace(contentType) ? item.FileType : contentType;

        var saved = await SaveAsNextVersionAsync(
            tenantId, workflowId, instanceId, attachment, fileStream, storedName, resolvedContentType, fileSize, userId, cancellationToken);

        await RecordEditedEventAsync(tenantId, attachment, saved.ItemId, saved.FileVersion, userId, cancellationToken);
        return saved;
    }

    private async Task<(RepositoryDetailDto Repository, RepositoryItemDetailDto Item)> LoadRepositoryItemAsync(
        Guid tenantId,
        AttachmentRow attachment,
        CancellationToken cancellationToken)
    {
        var repository = await _provisioner.GetRepositoryAsync(attachment.RepositoryId, tenantId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "The attachment's folder was not found.");

        RepositoryItemDetailDto? item;
        try
        {
            item = await _itemQuery.GetItemAsync(attachment.RepositoryId, tenantId, attachment.ItemId, cancellationToken);
        }
        catch (InvalidOperationException)
        {
            item = null;
        }

        if (item == null)
            throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "The attachment's file was not found.");
        return (repository, item);
    }

    /// <summary>
    /// Stores <paramref name="fileStream"/> in the attachment's folder under <paramref name="storedName"/>
    /// (same name = next version) and adds it to the ticket as a new attachment row.
    /// </summary>
    private async Task<WorkflowAttachmentReplaceResult> SaveAsNextVersionAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        AttachmentRow attachment,
        Stream fileStream,
        string storedName,
        string? resolvedContentType,
        long fileSize,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var (repository, item) = await LoadRepositoryItemAsync(tenantId, attachment, cancellationToken);

        // Same folder fields and name as the current version, so the upload lands next to it as
        // the next version (RepositoryItemVersionResolver keys on folder + base file name).
        var metadataJson = BuildMetadataJson(repository.Fields, item.Fields);

        var upload = await _archiveUpload.UploadItemAsync(
            attachment.RepositoryId,
            tenantId,
            new RepositoryUploadItemRequest(
                fileStream,
                storedName,
                resolvedContentType,
                WorkflowId: null,
                ProcessId: null,
                InstanceId: null,
                TransactionId: null,
                StorageProviderCode: item.StorageProviderCode,
                FileSize: fileSize,
                Metadata: metadataJson,
                AllowIncompleteFolderMetadata: true),
            userId,
            cancellationToken);

        // The new version is its own attachment row (keeps the form field link of the original),
        // so the ticket lists every version; older rows stay as they were.
        var newAttachmentId = await _workflowAttach.AttachAsync(
            workflowId,
            instanceId,
            transactionId: null,
            attachment.RepositoryId,
            upload.ItemId,
            upload.FileName,
            upload.FilePath,
            fileSize,
            resolvedContentType,
            userId,
            cancellationToken: cancellationToken,
            formJsonId: attachment.FormJsonId);

        await _processAddon.InsertAsync(
            workflowId,
            instanceId,
            attachment.RepositoryId,
            upload.ItemId,
            upload.FileName,
            null,
            userId,
            cancellationToken);

        await _itemActivity.LinkItemToWorkflowInstanceAsync(
            attachment.RepositoryId,
            tenantId,
            upload.ItemId,
            instanceId,
            userId,
            cancellationToken);

        return new WorkflowAttachmentReplaceResult(
            newAttachmentId,
            attachment.Id,
            attachment.RepositoryId,
            attachment.ItemId,
            upload.ItemId,
            upload.FileName,
            upload.FileVersion);
    }

    /// <summary>
    /// Null when the user may edit the attachment; otherwise a short reason for the user.
    /// Rules (same as V5): the user must have the ticket open in their inbox (an open task for
    /// them or their group). Then the person who uploaded the file may always edit it; anyone
    /// else follows the step's "Editable fields" setting: All = yes, None = no, Custom = only
    /// files uploaded through a form field listed in the user's rule. "Uploaded" means version 1:
    /// editing a file doesn't make the editor its uploader.
    /// </summary>
    private async Task<string?> FindDenyReasonAsync(
        Guid workflowId,
        Guid instanceId,
        AttachmentRow attachment,
        Guid originalUploader,
        Guid userId,
        CancellationToken cancellationToken)
    {
        if (!EditableExtensions.Contains(Path.GetExtension(attachment.FileName)))
            return "This file type can't be edited online.";

        var activityIds = await FindOpenActivityIdsForUserAsync(workflowId, instanceId, userId, cancellationToken);
        if (activityIds.Count == 0)
            return "You can edit attachments only while the request is in your inbox.";

        if (originalUploader == userId)
            return null;

        var blocks = await LoadBlockSettingsAsync(workflowId, activityIds, cancellationToken);
        foreach (var activityId in activityIds)
        {
            blocks.TryGetValue(activityId, out var settings);
            if (StageAllowsEdit(settings, attachment.FormJsonId, userId))
                return null;
        }

        return "This step doesn't let you edit this attachment.";
    }

    private static bool StageAllowsEdit(JsonElement? settings, string? formJsonId, Guid userId)
    {
        if (settings is not JsonElement s || s.ValueKind != JsonValueKind.Object)
            return true; // No settings saved for the step: the builder's default is "All fields".

        var mode = ReadString(s, "formEditAccess")?.Trim().ToUpperInvariant();
        if (mode == "NONE")
            return false;
        if (mode != "CUSTOM")
            return true; // ALL, FULL (older workflows) or unset.

        if (string.IsNullOrWhiteSpace(formJsonId))
            return false;

        var rule = FindAccessRule(s, userId);
        if (rule is not JsonElement r
            || !r.TryGetProperty("formFields", out var fields)
            || fields.ValueKind != JsonValueKind.Array)
            return false;

        foreach (var field in fields.EnumerateArray())
        {
            var id = field.ValueKind switch
            {
                JsonValueKind.String => field.GetString(),
                JsonValueKind.Number => field.GetRawText(),
                _ => null
            };
            if (!string.IsNullOrWhiteSpace(id)
                && string.Equals(id.Trim(), formJsonId.Trim(), StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return false;
    }

    /// <summary>
    /// Same as the web's findStageAccessRule: the user's own rule, else a rule with no user,
    /// else the only rule of a single-user step. Never another user's rule.
    /// </summary>
    private static JsonElement? FindAccessRule(JsonElement settings, Guid userId)
    {
        if (!settings.TryGetProperty("formEditControls", out var rules) || rules.ValueKind != JsonValueKind.Array)
            return null;

        var list = rules.EnumerateArray().Where(r => r.ValueKind == JsonValueKind.Object).ToList();
        var me = userId.ToString("D");

        foreach (var rule in list)
        {
            if (string.Equals(ReadIdString(rule, "userId"), me, StringComparison.OrdinalIgnoreCase))
                return rule;
        }

        foreach (var rule in list)
        {
            if (string.IsNullOrWhiteSpace(ReadIdString(rule, "userId")))
                return rule;
        }

        if (list.Count == 1 && CountAssignedUsers(settings) <= 1)
            return list[0];

        return null;
    }

    private static int CountAssignedUsers(JsonElement settings)
    {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var key in new[] { "users", "selectedUsers" })
        {
            if (!settings.TryGetProperty(key, out var arr) || arr.ValueKind != JsonValueKind.Array)
                continue;
            foreach (var entry in arr.EnumerateArray())
            {
                var id = entry.ValueKind == JsonValueKind.Object ? ReadIdString(entry, "id") : ScalarToString(entry);
                if (!string.IsNullOrWhiteSpace(id))
                    ids.Add(id.Trim());
            }
        }
        return ids.Count;
    }

    private async Task<IReadOnlyList<string>> FindOpenActivityIdsForUserAsync(
        Guid workflowId,
        Guid instanceId,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT DISTINCT t.activity_id
            FROM workflow.transaction_{suffix} t
            WHERE t.workflow_instance_id = @InstanceId
              AND t.is_deleted = false
              AND t.action_status = @Open
              AND UPPER(TRIM(COALESCE(t.stage_type, ''))) <> @End
              AND t.activity_id IS NOT NULL
              AND (
                    t.activity_user_id = @UserId
                 OR (
                        t.activity_group_id IS NOT NULL
                    AND EXISTS (
                            SELECT 1 FROM workflow."groupUser" gu
                            WHERE gu."GroupId" = t.activity_group_id
                              AND gu."UserId" = @UserId
                              AND gu."IsDeleted" = false
                        )
                    )
              );
            """;

        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.AddWithValue("@Open", ActionStatusOpen);
        cmd.Parameters.AddWithValue("@End", EndStageType);

        var ids = new List<string>();
        try
        {
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var id = reader.IsDBNull(0) ? null : reader.GetString(0);
                if (!string.IsNullOrWhiteSpace(id))
                    ids.Add(id.Trim());
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            // Workflow has no transaction table yet: nobody has an open task.
        }

        return ids;
    }

    private async Task<Dictionary<string, JsonElement?>> LoadBlockSettingsAsync(
        Guid workflowId,
        IReadOnlyList<string> activityIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, JsonElement?>(StringComparer.OrdinalIgnoreCase);
        var json = await _jsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        if (string.IsNullOrWhiteSpace(json))
            return result;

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
                return result;

            var wanted = new HashSet<string>(activityIds, StringComparer.OrdinalIgnoreCase);
            foreach (var block in blocks.EnumerateArray())
            {
                var id = block.ValueKind == JsonValueKind.Object ? ReadIdString(block, "id") : null;
                if (id == null || !wanted.Contains(id))
                    continue;
                result[id] = block.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object
                    ? settings.Clone()
                    : null;
            }
        }
        catch (JsonException ex)
        {
            _logger.LogWarning(ex, "Workflow {WorkflowId} JSON could not be read for attachment edit access.", workflowId);
        }

        return result;
    }

    private async Task<AttachmentRow?> LoadAttachmentAsync(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        CancellationToken cancellationToken)
    {
        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT id, repository_id, item_id, form_json_id, file_name, created_by
            FROM workflow.workflow_attachments_{suffix}
            WHERE id = @Id AND workflow_instance_id = @InstanceId AND is_deleted = false
            LIMIT 1;
            """;

        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", attachmentId);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);

        try
        {
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;

            // Rows linked by file path only (older uploads) have no repository item to version.
            if (reader.IsDBNull(1) || reader.IsDBNull(2))
                throw new WorkflowAttachmentEditException(
                    WorkflowAttachmentEditError.Invalid,
                    "This attachment isn't stored in a folder, so it can't be edited online.");

            return new AttachmentRow(
                reader.GetGuid(0),
                reader.GetGuid(1),
                reader.GetGuid(2),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.IsDBNull(4) ? string.Empty : reader.GetString(4),
                reader.IsDBNull(5) ? Guid.Empty : reader.GetGuid(5));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return null;
        }
    }

    /// <summary>
    /// The versions of this attachment's document on the ticket: the attachment rows whose file
    /// sits in the same folder with the same base name (EDIT-TEST-1.docx, EDIT-TEST-1_v2.docx, ...).
    /// </summary>
    private async Task<VersionSeries> LoadVersionSeriesAsync(
        Guid workflowId,
        Guid instanceId,
        AttachmentRow attachment,
        CancellationToken cancellationToken)
    {
        var fallback = new VersionSeries(false, attachment.CreatedBy);
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null)
            return fallback;

        var repository = await _provisioner.GetRepositoryAsync(attachment.RepositoryId, tenantId.Value, cancellationToken);
        if (repository == null || !ItemsTableName.IsMatch(repository.ItemsTableName ?? string.Empty))
            return fallback;

        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT a.created_by, i.id, i.file_name, i.file_version, i.folder_id, a.created_at_utc
            FROM workflow.workflow_attachments_{suffix} a
            JOIN repository.{repository.ItemsTableName} i ON i.id = a.item_id
            WHERE a.workflow_instance_id = @InstanceId
              AND a.repository_id = @RepositoryId
              AND a.is_deleted = false
              AND i.is_deleted = false;
            """;

        var rows = new List<(Guid CreatedBy, Guid ItemId, string FileName, int Version, Guid? FolderId, DateTime CreatedAt)>();
        try
        {
            await using var connection = await OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            cmd.Parameters.AddWithValue("@RepositoryId", attachment.RepositoryId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                rows.Add((
                    reader.IsDBNull(0) ? Guid.Empty : reader.GetGuid(0),
                    reader.GetGuid(1),
                    reader.IsDBNull(2) ? string.Empty : reader.GetString(2),
                    reader.IsDBNull(3) ? 1 : Convert.ToInt32(reader.GetValue(3), CultureInfo.InvariantCulture),
                    reader.IsDBNull(4) ? null : reader.GetGuid(4),
                    reader.IsDBNull(5) ? DateTime.MinValue : reader.GetDateTime(5)));
            }
        }
        catch (PostgresException ex)
        {
            _logger.LogWarning(ex, "Version list not read for attachment {AttachmentId}.", attachment.Id);
            return fallback;
        }

        var current = rows.FirstOrDefault(r => r.ItemId == attachment.ItemId);
        if (current.ItemId == Guid.Empty)
            return fallback;

        var baseName = BaseFileName(current.FileName);
        var series = rows
            .Where(r => r.FolderId == current.FolderId
                && string.Equals(BaseFileName(r.FileName), baseName, StringComparison.OrdinalIgnoreCase))
            .ToList();

        var first = series.OrderBy(r => r.Version).ThenBy(r => r.CreatedAt).First();
        return new VersionSeries(
            series.Any(r => r.Version > current.Version),
            first.CreatedBy == Guid.Empty ? attachment.CreatedBy : first.CreatedBy);
    }

    /// <summary>"EDIT-TEST-1_v3.docx" → "EDIT-TEST-1.docx" (same rule as the repository's versioning).</summary>
    private static string BaseFileName(string fileName)
    {
        var name = Path.GetFileName(fileName.Trim());
        var ext = Path.GetExtension(name);
        var stem = VersionSuffix.Replace(Path.GetFileNameWithoutExtension(name), string.Empty);
        return stem + ext;
    }

    private sealed record VersionSeries(bool HasNewerVersion, Guid OriginalUploader);

    private async Task RecordEditedEventAsync(
        Guid tenantId,
        AttachmentRow attachment,
        Guid newItemId,
        int fileVersion,
        Guid userId,
        CancellationToken cancellationToken)
    {
        try
        {
            await _itemActivity.RecordTimelineEventAsync(
                attachment.RepositoryId,
                tenantId,
                newItemId,
                "edited",
                "Document edited",
                $"Edited from a request; saved as version {fileVersion}.",
                "User",
                null,
                userId,
                userId,
                cancellationToken);
        }
        catch (Exception ex)
        {
            // Timeline table may be missing on older tenants; the save itself succeeded.
            _logger.LogWarning(ex, "Timeline event not recorded for edited attachment {AttachmentId}.", attachment.Id);
        }
    }

    /// <summary>The current version's repository field values, keyed by column name.</summary>
    internal static string? BuildMetadataJson(
        IReadOnlyList<RepositoryFieldDto> fields,
        IReadOnlyDictionary<string, object?> values)
    {
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var field in fields)
        {
            var key = string.IsNullOrWhiteSpace(field.SqlColumnName) ? field.Name : field.SqlColumnName;
            if (string.IsNullOrWhiteSpace(key) || !values.TryGetValue(key, out var raw) || raw == null)
                continue;

            var text = raw switch
            {
                DateTime dt => dt.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                DateOnly d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                DateTimeOffset dto => dto.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
                _ => raw.ToString()
            };
            if (!string.IsNullOrWhiteSpace(text))
                metadata[key.Trim()] = text;
        }

        return metadata.Count == 0 ? null : JsonSerializer.Serialize(metadata);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private static string? ReadString(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var prop) ? ScalarToString(prop) : null;

    private static string? ReadIdString(JsonElement obj, string name)
    {
        var value = ReadString(obj, name);
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    private static string? ScalarToString(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.String => value.GetString(),
        JsonValueKind.Number => value.GetRawText(),
        _ => null
    };

    private sealed record AttachmentRow(
        Guid Id,
        Guid RepositoryId,
        Guid ItemId,
        string? FormJsonId,
        string FileName,
        Guid CreatedBy);
}
