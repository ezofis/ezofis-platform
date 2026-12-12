using System.Text.Json;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.BlobStorage;
using SaaSApp.Repository.Application;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Billing;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Api.Services.Files;

/// <summary>
/// Files a received upload into its target with the service the web app's own (multipart) upload route uses, and that
/// route's permission checks (design 9.4: "permissions of that service apply"):
/// <list type="bullet">
/// <item><c>repository</c> — <c>POST /api/repositories/{id}/items/upload-archive</c>: folder security "upload"; the folders come from the metadata. With <c>ocr</c>, OCR first reads the fields the person did not send.</item>
/// <item><c>request_attachment</c> — <c>POST /api/workflows/{wid}/instances/{iid}/attachments</c>; the person must be able to open the workflow.</item>
/// <item><c>request_attachment_version</c> — <c>PUT …/attachments/{aid}/content</c>: the attachment edit rules.</item>
/// <item><c>form_master_file</c> — <c>POST /api/form/uploadMasterFile</c>: "add entries" on the form.</item>
/// <item><c>connector_drive</c> — <c>POST /api/connector/{id}/files/upload</c>.</item>
/// <item><c>agent_test_file</c> — <c>POST /api/agent-builder/test-files</c>: Agent Builder on for the organization and the route's actions.</item>
/// <item><c>staged</c> — nothing to file: the bytes wait for <c>request_start</c>, <c>doc_classify</c> or <c>doc_ocr_extract</c> (<see cref="IStagedUploads"/>).</item>
/// </list>
/// </summary>
public sealed class UploadTargetFinisher : IUploadTargetFinisher
{
    private readonly IServiceProvider _services;
    private readonly ILogger<UploadTargetFinisher> _logger;

    public UploadTargetFinisher(IServiceProvider services, ILogger<UploadTargetFinisher> logger)
    {
        _services = services;
        _logger = logger;
    }

    public Task<FinishResult> FinishAsync(FilesCaller caller, string kind, JsonElement target, UploadedFile file, CancellationToken ct) => kind switch
    {
        UploadPurposes.Repository => RepositoryAsync(caller, target, file, ct),
        UploadPurposes.RequestAttachment => RequestAttachmentAsync(caller, target, file, ct),
        UploadPurposes.RequestAttachmentVersion => RequestAttachmentVersionAsync(caller, target, file, ct),
        UploadPurposes.FormMasterFile => FormMasterFileAsync(caller, target, file, ct),
        UploadPurposes.DataTableImport => DataTableImportAsync(caller, target, file, ct),
        UploadPurposes.ConnectorDrive => ConnectorDriveAsync(target, file, ct),
        UploadPurposes.AgentTestFile => AgentTestFileAsync(caller, file, ct),
        UploadPurposes.Staged => Task.FromResult(FinishResult.Done(new Dictionary<string, object?>())),
        _ => Task.FromResult(FinishResult.Refused(FilesOutcome.Invalid($"Unknown target kind {kind}."))),
    };

    private async Task<FinishResult> RepositoryAsync(FilesCaller caller, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        if (!TryGuid(target, "repository_id", out var repositoryId))
            return Missing("repository_id");
        foreach (var unsupported in new[] { "version_of_item_id", "folder_path" })
        {
            if (target.TryGetProperty(unsupported, out var v) && v.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined or JsonValueKind.False))
                return FinishResult.Refused(FilesOutcome.Invalid(unsupported == "folder_path"
                    ? "folder_path is not supported yet: the folders come from the repository's folder fields, so send them in metadata."
                    : $"{unsupported} is not supported by file_upload_finish yet."));
        }

        var metadata = MetadataJson(target);
        if (metadata.Error is not null)
            return FinishResult.Refused(FilesOutcome.Invalid(metadata.Error));

        if (!caller.IsAdmin)
        {
            var security = _services.GetRequiredService<IRepositorySecurityService>();
            if (!await security.CanAccessRepositoryAsync(repositoryId, caller.TenantId, caller.UserId, isAdmin: false, RepositorySecurityPermissions.Upload, ct))
                return Forbidden("You may not upload files into this repository.");
        }

        var wantsOcr = target.TryGetProperty("ocr", out var ocr) && ocr.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined or JsonValueKind.False);
        var upload = _services.GetRequiredService<IRepositoryArchiveFileUploadService>();
        try
        {
            var values = RepositoryFormMetadataCollector.Collect(metadata.Json);
            var content = file.Content;
            Dictionary<string, string>? filled = null;
            using var buffer = new MemoryStream();
            if (wantsOcr)
            {
                // OCR runs before anything is filed, so a refusal leaves the upload ready to be finished again.
                var read = await ReadWithOcrAsync(caller, repositoryId, file, buffer, ct);
                if (read.Refusal is not null)
                    return FinishResult.Refused(read.Refusal);
                (values, filled) = UploadOcr.Merge(values, read.Fields);
                content = buffer;
            }

            var result = await upload.UploadItemAsync(
                repositoryId,
                caller.TenantId,
                new RepositoryUploadItemRequest(content, file.FileName, file.ContentType, FileSize: file.SizeBytes,
                    Metadata: RepositoryFormMetadataCollector.ToMetadataJson(values)),
                caller.UserId,
                ct);
            return FinishResult.Done(new Dictionary<string, object?>
            {
                ["repository_id"] = repositoryId,
                ["item_id"] = result.ItemId,
                ["file_name"] = result.FileName,
                ["file_version"] = result.FileVersion,
                ["folder"] = result.FolderPathSegments,
                ["ocr"] = new { job_id = (string?)null, done = wantsOcr, fields_filled = filled },
            });
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            // The same messages the upload route answers (missing folder fields, unknown repository, …).
            return FinishResult.Refused(FilesOutcome.Invalid(ex.Message));
        }
    }

    /// <summary>
    /// <c>ocr: true</c>: the OCR the web app runs before it files a document (<c>POST /api/uploadAndIndex/uploadForOcr</c>),
    /// with that route's credit check. Leaves the file in <paramref name="buffer"/>, rewound for the filing.
    /// </summary>
    private async Task<(IReadOnlyList<UploadIndexFieldDto>? Fields, FilesOutcome? Refusal)> ReadWithOcrAsync(
        FilesCaller caller, Guid repositoryId, UploadedFile file, MemoryStream buffer, CancellationToken ct)
    {
        if (!RepositoryOcrFileSupport.SupportsAgentOcr(file.FileName, file.ContentType))
            return (null, FilesOutcome.Invalid("OCR reads PDF, image, Word and Excel files. Finish again without ocr to file this one."));
        if (file.SizeBytes > UploadOcr.MaxBytes)
            return (null, FilesOutcome.Invalid("OCR reads files up to 100 MB. Finish again without ocr to file this one."));
        if (!await _services.GetRequiredService<ICreditGate>().HasCreditsAsync(caller.TenantId, 1, ct))
            return (null, FilesOutcome.Error(StatusCodes.Status402PaymentRequired, CreditsExhaustedException.Code, CreditsExhaustedException.DefaultMessage));

        await file.Content.CopyToAsync(buffer, ct);
        try
        {
            using var copy = new MemoryStream(buffer.ToArray(), writable: false);
            var result = await _services.GetRequiredService<IRepositoryUploadIndexService>().UploadForOcrAsync(
                repositoryId, caller.TenantId, copy, fieldsJson: null, pageNo: null, ocrType: null, validateType: null, file.FileName, ct);
            buffer.Position = 0;
            return (result.OcrFieldList, null);
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "OCR service unreachable while finishing upload {UploadId}", file.UploadId);
            return (null, FilesOutcome.Error(StatusCodes.Status503ServiceUnavailable, "ocr_unavailable",
                "The OCR service is not available right now. Nothing was filed; finish again later, or without ocr."));
        }
        catch (TaskCanceledException ex) when (!ct.IsCancellationRequested)
        {
            _logger.LogWarning(ex, "OCR service timed out while finishing upload {UploadId}", file.UploadId);
            return (null, FilesOutcome.Error(StatusCodes.Status504GatewayTimeout, "ocr_timeout",
                "The OCR service took too long to answer. Nothing was filed; finish again later, or without ocr."));
        }
    }

    private async Task<FinishResult> RequestAttachmentAsync(FilesCaller caller, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        if (!TryGuid(target, "workflow_id", out var workflowId))
            return Missing("workflow_id");
        if (!TryGuid(target, "request_id", out var instanceId))
            return Missing("request_id");
        if (!TryGuid(target, "repository_id", out var repositoryId))
            return Missing("repository_id", "the repository the request files its attachments in");
        var metadata = MetadataJson(target);
        if (metadata.Error is not null)
            return FinishResult.Refused(FilesOutcome.Invalid(metadata.Error));

        if (!caller.IsAdmin && !await _services.GetRequiredService<IWorkflowSecurityService>().CanAccessWorkflowAsync(workflowId, caller.UserId, ct))
            return Forbidden("You may not open this workflow's requests.");

        try
        {
            var merged = RepositoryFormMetadataCollector.ToMetadataJson(RepositoryFormMetadataCollector.Collect(metadata.Json));
            var result = await _services.GetRequiredService<IWorkflowAttachmentArchiveService>().UploadAsync(
                caller.TenantId, workflowId, instanceId, repositoryId, file.Content, file.FileName, file.ContentType, file.SizeBytes,
                merged, transactionId: null, caller.UserId, ct);
            return FinishResult.Done(new Dictionary<string, object?>
            {
                ["workflow_id"] = workflowId,
                ["request_id"] = instanceId,
                ["attachment_id"] = result.AttachmentId,
                ["repository_id"] = result.RepositoryId,
                ["item_id"] = result.ItemId,
                ["file_name"] = result.FileName,
                ["file_version"] = result.FileVersion,
            });
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("not found", StringComparison.OrdinalIgnoreCase)
            || ex.Message.Contains("does not belong", StringComparison.OrdinalIgnoreCase))
        {
            return FinishResult.Refused(FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", ex.Message));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return FinishResult.Refused(FilesOutcome.Invalid(ex.Message));
        }
    }

    private async Task<FinishResult> RequestAttachmentVersionAsync(FilesCaller caller, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        if (!TryGuid(target, "workflow_id", out var workflowId))
            return Missing("workflow_id");
        if (!TryGuid(target, "request_id", out var instanceId))
            return Missing("request_id");
        if (!TryGuid(target, "attachment_id", out var attachmentId))
            return Missing("attachment_id");
        Guid? expected = TryGuid(target, "expected_item_id", out var e) ? e : null;

        try
        {
            var result = await _services.GetRequiredService<IWorkflowAttachmentEditService>().ReplaceContentAsync(
                caller.TenantId, workflowId, instanceId, attachmentId, file.Content, file.FileName, file.ContentType, file.SizeBytes,
                expected, caller.UserId, ct);
            return FinishResult.Done(new Dictionary<string, object?>
            {
                ["workflow_id"] = workflowId,
                ["request_id"] = instanceId,
                ["attachment_id"] = result.AttachmentId,
                ["previous_attachment_id"] = result.PreviousAttachmentId,
                ["repository_id"] = result.RepositoryId,
                ["item_id"] = result.ItemId,
                ["file_name"] = result.FileName,
                ["file_version"] = result.FileVersion,
            });
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return FinishResult.Refused(ex.Error switch
            {
                WorkflowAttachmentEditError.NotFound => FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", ex.Message),
                WorkflowAttachmentEditError.Forbidden => FilesOutcome.Forbidden(ex.Message),
                WorkflowAttachmentEditError.Conflict => FilesOutcome.Error(StatusCodes.Status409Conflict, "stale_attachment", ex.Message),
                _ => FilesOutcome.Invalid(ex.Message),
            });
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            _logger.LogWarning(ex, "New attachment version from an upload failed.");
            return FinishResult.Refused(FilesOutcome.Invalid("The new version could not be saved."));
        }
    }

    private async Task<FinishResult> FormMasterFileAsync(FilesCaller caller, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        var formId = Text(target, "form_id");
        if (formId is null)
            return Missing("form_id");

        var access = await _services.GetRequiredService<IFormService>().GetAccessAsync(formId, caller.UserId, ct);
        if (access is not null && !access.CanAddEntries)
            return Forbidden("You don't have permission to add or change entries in this form.");

        try
        {
            var result = await _services.GetRequiredService<IFormMasterFileUploadService>().UploadMasterFileAsync(
                new FormMasterFileUploadRequest(formId, Text(target, "workflow_id"), Text(target, "request_id"), file.Content, file.FileName, file.ContentType, file.SizeBytes),
                caller.UserId,
                ct);
            return FinishResult.Done(new Dictionary<string, object?>
            {
                ["form_id"] = formId,
                ["import_id"] = result.MasterFileProcessId,
                ["message"] = "The rows are being imported in the background; you get a notification when it is done.",
            });
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            return FinishResult.Refused(FilesOutcome.Invalid(ex.Message));
        }
    }

    private async Task<FinishResult> DataTableImportAsync(FilesCaller caller, JsonElement target, UploadedFile file, CancellationToken ct)
    {
        if (!TryGuid(target, "table_id", out var tableId))
            return Missing("table_id");
        var replace = string.Equals(Text(target, "mode"), DataTableImportModes.Replace, StringComparison.OrdinalIgnoreCase);
        var mode = replace ? DataTableImportModes.Replace : DataTableImportModes.Append;
        var sheet = Text(target, "sheet_name");
        var tables = _services.GetRequiredService<IDataTableService>();
        var user = new DataTableCaller(caller.UserId, caller.IsAdmin);
        try
        {
            var table = await tables.GetAsync(caller.TenantId, user, tableId, ct);
            if (table is null)
                return FinishResult.Refused(FilesOutcome.NotFound());

            // The table service reads and closes the stream it is given, so each call gets its own copy.
            byte[] content;
            using (var all = new MemoryStream())
            {
                await file.Content.CopyToAsync(all, ct);
                content = all.ToArray();
            }

            var mapping = ExplicitMapping(target);
            if (mapping is null)
            {
                await using var previewBytes = new MemoryStream(content, writable: false);
                var preview = await tables.PreviewFileAsync(previewBytes, file.FileName, sheet, ct);
                mapping = table.Columns
                    .Select(c => (Column: c, Field: preview.Fields.FirstOrDefault(f =>
                        string.Equals(f.Name.Trim(), c.Label.Trim(), StringComparison.OrdinalIgnoreCase)
                        || string.Equals(f.Name.Trim(), c.Key, StringComparison.OrdinalIgnoreCase))))
                    .Where(p => p.Field is not null)
                    .Select(p => new DataTableFieldMapDto(p.Column.Key, p.Field!.Name))
                    .ToList();
                if (mapping.Count == 0)
                    return FinishResult.Refused(FilesOutcome.Invalid(
                        "No column of the table has the same name as a heading in the file. The file has: "
                        + string.Join(", ", preview.Fields.Select(f => f.Name))
                        + ". Pair them in target.mapping as [{column_key, source_field}]."));
            }

            await using var importBytes = new MemoryStream(content, writable: false);
            var result = await tables.ImportFileAsync(caller.TenantId, user, tableId, importBytes, file.FileName, sheet, mapping, mode, ct);
            if (result is null)
                return FinishResult.Refused(FilesOutcome.NotFound());
            return FinishResult.Done(new Dictionary<string, object?>
            {
                ["table_id"] = tableId,
                ["mode"] = result.Mode,
                ["imported"] = result.Imported,
                ["skipped"] = result.Skipped,
                ["running"] = result.Running,
                ["message"] = result.Running
                    ? "The import is still going. Follow it with data_table_job."
                    : "The rows are in the table.",
            });
        }
        catch (DataTableForbiddenException ex)
        {
            return Forbidden(ex.Message);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            return FinishResult.Refused(FilesOutcome.Invalid(ex.Message));
        }
    }

    /// <summary><c>target.mapping</c>: [{column_key, source_field}], or null when it was not given (the file's headings are matched by name).</summary>
    private static List<DataTableFieldMapDto>? ExplicitMapping(JsonElement target)
    {
        if (!target.TryGetProperty("mapping", out var m) || m.ValueKind != JsonValueKind.Array)
            return null;
        var list = new List<DataTableFieldMapDto>();
        foreach (var item in m.EnumerateArray())
        {
            var column = item.ValueKind == JsonValueKind.Object ? Text(item, "column_key") : null;
            var field = item.ValueKind == JsonValueKind.Object ? Text(item, "source_field") : null;
            if (column is not null && field is not null)
                list.Add(new DataTableFieldMapDto(column, field));
        }

        return list.Count == 0 ? null : list;
    }

    private async Task<FinishResult> ConnectorDriveAsync(JsonElement target, UploadedFile file, CancellationToken ct)
    {
        if (!TryGuid(target, "connector_id", out var connectorId))
            return Missing("connector_id");
        var path = Text(target, "path") ?? "";
        try
        {
            await _services.GetRequiredService<IConnectorOAuthService>().UploadFileAsync(connectorId, path, file.FileName, file.Content, file.ContentType, ct);
            return FinishResult.Done(new Dictionary<string, object?> { ["connector_id"] = connectorId, ["path"] = path, ["file_name"] = file.FileName });
        }
        catch (Exception ex) when (ex is InvalidOperationException or NotSupportedException)
        {
            return FinishResult.Refused(FilesOutcome.Invalid(ex.Message));
        }
    }

    private async Task<FinishResult> AgentTestFileAsync(FilesCaller caller, UploadedFile file, CancellationToken ct)
    {
        var options = _services.GetRequiredService<IOptions<AgentBuilderOptions>>().Value;
        if (!options.Enabled || !options.IsTenantAllowed(caller.TenantId))
            return FinishResult.Refused(FilesOutcome.Error(StatusCodes.Status404NotFound, "agent_builder_disabled", "Agent Builder is not on for this organization."));

        var permissions = await _services.GetRequiredService<IAgentBuilderAuthorizer>().GetPermissionsAsync(ct);
        foreach (var needed in options.RequiredActions(AgentBuilderRoutes.TestFiles))
        {
            if (!permissions.Has(needed))
                return Forbidden($"Uploading test files needs the Agent Builder \"{needed}\" action.");
        }

        var blobs = _services.GetRequiredService<IEzofisBlobStorageService>();
        if (!blobs.IsConfigured)
            return FinishResult.Refused(FilesOutcome.Error(StatusCodes.Status503ServiceUnavailable, "storage_unavailable", "File storage is not available."));

        var path = AgentBuilderController.BuildTestFilePath(file.FileName, DateTime.UtcNow);
        await blobs.GetBlobClient(caller.TenantId, path).UploadAsync(file.Content, overwrite: true, ct);
        _logger.LogInformation("Agent Builder test file uploaded through an upload session {Via}", caller.Via);
        // Same shape as POST /api/agent-builder/test-files: the path goes into agent_test_run's sample files.
        return FinishResult.Done(new Dictionary<string, object?>
        {
            ["test_file"] = new { name = Path.GetFileName(path)[(Path.GetFileName(path).IndexOf('_') + 1)..], path, size = file.SizeBytes },
        });
    }

    // ------------------------------------------------------------------------------------------------ helpers

    private static FinishResult Missing(string name, string? what = null) =>
        FinishResult.Refused(FilesOutcome.Invalid($"target.{name} is required{(what is null ? "" : $" ({what})")}."));

    private static FinishResult Forbidden(string message) => FinishResult.Refused(FilesOutcome.Forbidden(message));

    private static bool TryGuid(JsonElement target, string name, out Guid value)
    {
        value = Guid.Empty;
        return target.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && Guid.TryParse(v.GetString(), out value) && value != Guid.Empty;
    }

    private static string? Text(JsonElement target, string name) =>
        target.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString())
            ? v.GetString()!.Trim()
            : null;

    /// <summary><c>metadata</c> as the JSON text the upload routes take: an object of field values, or that object as a string.</summary>
    private static (string? Json, string? Error) MetadataJson(JsonElement target)
    {
        if (!target.TryGetProperty("metadata", out var m) || m.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return (null, null);
        if (m.ValueKind == JsonValueKind.Object)
            return (m.GetRawText(), null);
        if (m.ValueKind == JsonValueKind.String)
            return (m.GetString(), null);
        return (null, "target.metadata must be an object of field values, e.g. {\"Invoice Number\": \"INV-1\"}.");
    }
}
