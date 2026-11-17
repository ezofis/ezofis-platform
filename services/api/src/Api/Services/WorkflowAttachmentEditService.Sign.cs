using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;
using SaaSApp.Repository.Infrastructure.Services;

namespace SaaSApp.Api.Services;

/// <summary>
/// Step option "Document e-Sign" (designer JSON settings <c>documentSign</c>,
/// <c>documentSignUsers</c>, <c>documentSignGroups</c>): the chosen users/groups (or, when none
/// are chosen, everyone assigned to the step) sign an attachment while the request is in their
/// inbox. Only PDF attachments can be signed; the signature is stamped into a copy that is added as the
/// newest attachment, and Approve/Submit waits until the acting signer has signed.
/// </summary>
public interface IWorkflowAttachmentSignService
{
    Task<WorkflowAttachmentSignAccess> GetSignAccessAsync(
        Guid workflowId, Guid instanceId, Guid attachmentId, Guid userId, CancellationToken cancellationToken = default);

    /// <summary>The PDF attachment to sign on. Same access rules as signing.</summary>
    Task<(byte[] Pdf, string FileName)> OpenSignDocumentAsync(
        Guid tenantId, Guid workflowId, Guid instanceId, Guid attachmentId, Guid userId, CancellationToken cancellationToken = default);

    Task<WorkflowAttachmentReplaceResult> SignAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        IReadOnlyList<WorkflowAttachmentSignPlacement> placements,
        Guid? expectedItemId,
        Guid userId,
        CancellationToken cancellationToken = default);

    /// <summary>Whether the user must sign at their current step(s) of this request, and whether they did.</summary>
    Task<WorkflowSignStatus> GetSignStatusAsync(
        Guid workflowId, Guid instanceId, Guid userId, CancellationToken cancellationToken = default);
}

public sealed record WorkflowAttachmentSignAccess(Guid AttachmentId, bool CanSign, bool Signed, string? Reason);

/// <summary>One placed signature: PDF page (1-based), position/size in PDF points from the top-left of the page.</summary>
public sealed record WorkflowAttachmentSignPlacement(
    int PageNumber, double X, double Y, double Width, double Height, string SignatureImageBase64);

public sealed record WorkflowSignStatus(bool Required, bool Signed);

public sealed partial class WorkflowAttachmentEditService : IWorkflowAttachmentSignService
{
    private static readonly HashSet<string> SignableExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".pdf"
    };

    /// <summary>Actions that never need a signature first.</summary>
    private static readonly Regex NoSignatureActions = new(
        @"reject|forward|return|send\s*back|cancel", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly ConcurrentDictionary<string, bool> SignatureTableEnsured = new();

    public async Task<WorkflowAttachmentSignAccess> GetSignAccessAsync(
        Guid workflowId, Guid instanceId, Guid attachmentId, Guid userId, CancellationToken cancellationToken = default)
    {
        var attachment = await LoadAttachmentAsync(workflowId, instanceId, attachmentId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "Attachment not found.");

        var (reason, activities) = await FindSignDenyReasonAsync(workflowId, instanceId, attachment, userId, cancellationToken);
        var signed = activities.Count > 0 && await HasSignedAllAsync(workflowId, instanceId, activities, userId, cancellationToken);
        return new WorkflowAttachmentSignAccess(attachment.Id, reason == null, signed, reason);
    }

    public async Task<(byte[] Pdf, string FileName)> OpenSignDocumentAsync(
        Guid tenantId, Guid workflowId, Guid instanceId, Guid attachmentId, Guid userId, CancellationToken cancellationToken = default)
    {
        var attachment = await LoadAttachmentAsync(workflowId, instanceId, attachmentId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "Attachment not found.");
        var (reason, _) = await FindSignDenyReasonAsync(workflowId, instanceId, attachment, userId, cancellationToken);
        if (reason != null)
            throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.Forbidden, reason);

        var pdf = await LoadAsPdfAsync(tenantId, attachment, cancellationToken);
        return (pdf, SignedFileName(attachment.FileName));
    }

    public async Task<WorkflowAttachmentReplaceResult> SignAsync(
        Guid tenantId,
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        IReadOnlyList<WorkflowAttachmentSignPlacement> placements,
        Guid? expectedItemId,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        if (placements.Count == 0)
            throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.Invalid, "Place your signature on the document first.");

        var attachment = await LoadAttachmentAsync(workflowId, instanceId, attachmentId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "Attachment not found.");

        if (expectedItemId is Guid expected && expected != Guid.Empty && expected != attachment.ItemId)
            throw new WorkflowAttachmentEditException(
                WorkflowAttachmentEditError.Conflict,
                "Someone saved a newer version of this file after you opened it. Open the latest version to sign it.");

        var (reason, activities) = await FindSignDenyReasonAsync(workflowId, instanceId, attachment, userId, cancellationToken);
        if (reason != null)
            throw new WorkflowAttachmentEditException(
                reason == SignNewerVersionMessage ? WorkflowAttachmentEditError.Conflict : WorkflowAttachmentEditError.Forbidden,
                reason);

        var pdf = await LoadAsPdfAsync(tenantId, attachment, cancellationToken);
        foreach (var placement in placements)
        {
            byte[] image;
            try
            {
                image = PdfSignatureStampService.DecodeSignatureImage(placement.SignatureImageBase64);
                using var input = new MemoryStream(pdf);
                pdf = PdfSignatureStampService.StampSignature(
                    input, placement.PageNumber, placement.X, placement.Y, placement.Width, placement.Height, image);
            }
            catch (ArgumentException ex)
            {
                throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.Invalid, ex.Message);
            }
        }

        await using var signedStream = new MemoryStream(pdf);
        var saved = await SaveAsNextVersionAsync(
            tenantId,
            workflowId,
            instanceId,
            attachment,
            signedStream,
            SignedFileName(attachment.FileName),
            "application/pdf",
            pdf.Length,
            userId,
            cancellationToken);

        await RecordSignatureAsync(workflowId, instanceId, activities, userId, saved, cancellationToken);

        try
        {
            await _itemActivity.RecordTimelineEventAsync(
                attachment.RepositoryId,
                tenantId,
                saved.ItemId,
                "signed",
                "Document signed",
                $"Signed from a request; saved as {saved.FileName}.",
                "User",
                null,
                userId,
                userId,
                cancellationToken);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Timeline event not recorded for signed attachment {AttachmentId}.", attachment.Id);
        }

        return saved;
    }

    public async Task<WorkflowSignStatus> GetSignStatusAsync(
        Guid workflowId, Guid instanceId, Guid userId, CancellationToken cancellationToken = default)
    {
        var activities = await FindSignerActivitiesAsync(workflowId, instanceId, userId, cancellationToken);
        if (activities.Count == 0 || !await HasPdfAttachmentAsync(workflowId, instanceId, cancellationToken))
            return new WorkflowSignStatus(false, false);
        return new WorkflowSignStatus(true, await HasSignedAllAsync(workflowId, instanceId, activities, userId, cancellationToken));
    }

    public async Task<string?> GetMissingSignatureMessageAsync(
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? action,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        if (!string.IsNullOrWhiteSpace(action) && NoSignatureActions.IsMatch(action))
            return null;

        var activities = (await FindSignerActivitiesAsync(workflowId, instanceId, userId, cancellationToken))
            .Where(a => string.Equals(a.ActivityId, activityId, StringComparison.OrdinalIgnoreCase))
            .ToList();
        if (activities.Count == 0 || !await HasPdfAttachmentAsync(workflowId, instanceId, cancellationToken))
            return null;

        return await HasSignedAllAsync(workflowId, instanceId, activities, userId, cancellationToken)
            ? null
            : "Please sign the document before continuing.";
    }

    private const string SignNewerVersionMessage =
        "A newer version of this file was saved. Open the latest version to sign it.";

    private async Task<(string? Reason, IReadOnlyList<SignerActivity> Activities)> FindSignDenyReasonAsync(
        Guid workflowId, Guid instanceId, AttachmentRow attachment, Guid userId, CancellationToken cancellationToken)
    {
        if (!SignableExtensions.Contains(Path.GetExtension(attachment.FileName)))
            return ("Only PDF files can be signed.", Array.Empty<SignerActivity>());

        var activities = await FindSignerActivitiesAsync(workflowId, instanceId, userId, cancellationToken);
        if (activities.Count == 0)
            return ("Only the signers chosen for this step can sign, while the request is in their inbox.", activities);

        var series = await LoadVersionSeriesAsync(workflowId, instanceId, attachment, cancellationToken);
        if (series.HasNewerVersion)
            return (SignNewerVersionMessage, activities);

        return (null, activities);
    }

    /// <summary>
    /// The user's open tasks on this request at steps with Document e-Sign on, where the user is a
    /// chosen signer (listed user, member of a listed group, or any assignee when none are listed).
    /// </summary>
    private async Task<IReadOnlyList<SignerActivity>> FindSignerActivitiesAsync(
        Guid workflowId, Guid instanceId, Guid userId, CancellationToken cancellationToken)
    {
        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT t.activity_id, MAX(t.created_at)
            FROM workflow.transaction_{suffix} t
            WHERE t.workflow_instance_id = @InstanceId
              AND t.is_deleted = false
              AND t.action_status = @Open
              AND UPPER(TRIM(COALESCE(t.stage_type, ''))) <> @End
              AND t.activity_id IS NOT NULL
              AND (
                    t.activity_user_id = @UserId
                 OR (t.activity_group_id IS NOT NULL AND EXISTS (
                        SELECT 1 FROM workflow."groupUser" gu
                        WHERE gu."GroupId" = t.activity_group_id AND gu."UserId" = @UserId AND gu."IsDeleted" = false))
              )
            GROUP BY t.activity_id;
            """;

        var open = new List<SignerActivity>();
        await using (var connection = await OpenAsync(cancellationToken))
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            cmd.Parameters.AddWithValue("@UserId", userId);
            cmd.Parameters.AddWithValue("@Open", ActionStatusOpen);
            cmd.Parameters.AddWithValue("@End", EndStageType);
            try
            {
                await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    var id = reader.IsDBNull(0) ? null : reader.GetString(0);
                    if (string.IsNullOrWhiteSpace(id))
                        continue;
                    var since = reader.IsDBNull(1) ? DateTime.MinValue : reader.GetDateTime(1);
                    open.Add(new SignerActivity(id.Trim(), since));
                }
            }
            catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
            {
                return Array.Empty<SignerActivity>();
            }
        }

        if (open.Count == 0)
            return open;

        var blocks = await LoadBlockSettingsAsync(workflowId, open.Select(a => a.ActivityId).ToList(), cancellationToken);
        var result = new List<SignerActivity>();
        foreach (var activity in open)
        {
            if (!blocks.TryGetValue(activity.ActivityId, out var settings)
                || settings is not JsonElement s
                || s.ValueKind != JsonValueKind.Object
                || !s.TryGetProperty("documentSign", out var flag)
                || flag.ValueKind != JsonValueKind.True)
                continue;

            var users = ReadIdList(s, "documentSignUsers");
            var groups = ReadIdList(s, "documentSignGroups");
            if ((users.Count == 0 && groups.Count == 0)
                || users.Contains(userId.ToString("D"))
                || await IsInAnyGroupAsync(userId, groups, cancellationToken))
                result.Add(activity);
        }

        return result;
    }

    private async Task<bool> IsInAnyGroupAsync(Guid userId, IReadOnlyCollection<string> groupIds, CancellationToken cancellationToken)
    {
        if (groupIds.Count == 0)
            return false;

        const string sql = """
            SELECT 1 FROM workflow."groupUser"
            WHERE "UserId" = @UserId AND "IsDeleted" = false AND "GroupId"::text = ANY(@GroupIds)
            LIMIT 1;
            """;
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.AddWithValue("@GroupIds", groupIds.Select(g => g.ToLowerInvariant()).ToArray());
        try
        {
            return await cmd.ExecuteScalarAsync(cancellationToken) != null;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return false;
        }
    }

    /// <summary>True when the user signed at each of these steps since the step's task was created.</summary>
    private async Task<bool> HasSignedAllAsync(
        Guid workflowId, Guid instanceId, IReadOnlyList<SignerActivity> activities, Guid userId, CancellationToken cancellationToken)
    {
        await EnsureSignatureTableAsync(cancellationToken);
        const string sql = """
            SELECT 1 FROM workflow.workflow_attachment_signatures
            WHERE workflow_id = @WorkflowId AND instance_id = @InstanceId AND activity_id = @ActivityId
              AND user_id = @UserId AND signed_at_utc >= @Since
            LIMIT 1;
            """;
        await using var connection = await OpenAsync(cancellationToken);
        foreach (var activity in activities)
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            cmd.Parameters.AddWithValue("@ActivityId", activity.ActivityId);
            cmd.Parameters.AddWithValue("@UserId", userId);
            cmd.Parameters.AddWithValue("@Since", DateTime.SpecifyKind(activity.TaskCreatedAt, DateTimeKind.Utc));
            if (await cmd.ExecuteScalarAsync(cancellationToken) == null)
                return false;
        }
        return true;
    }

    private async Task RecordSignatureAsync(
        Guid workflowId,
        Guid instanceId,
        IReadOnlyList<SignerActivity> activities,
        Guid userId,
        WorkflowAttachmentReplaceResult saved,
        CancellationToken cancellationToken)
    {
        await EnsureSignatureTableAsync(cancellationToken);
        const string sql = """
            INSERT INTO workflow.workflow_attachment_signatures
                (id, workflow_id, instance_id, activity_id, user_id, attachment_id, item_id, signed_at_utc)
            VALUES (@Id, @WorkflowId, @InstanceId, @ActivityId, @UserId, @AttachmentId, @ItemId, now());
            """;
        await using var connection = await OpenAsync(cancellationToken);
        foreach (var activity in activities)
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Id", Guid.NewGuid());
            cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
            cmd.Parameters.AddWithValue("@InstanceId", instanceId);
            cmd.Parameters.AddWithValue("@ActivityId", activity.ActivityId);
            cmd.Parameters.AddWithValue("@UserId", userId);
            cmd.Parameters.AddWithValue("@AttachmentId", saved.AttachmentId);
            cmd.Parameters.AddWithValue("@ItemId", saved.ItemId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    /// <summary>Same DDL as services/api/scripts/postgres/2026-11-17_workflow_attachment_signatures.sql.</summary>
    private async Task EnsureSignatureTableAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        if (SignatureTableEnsured.ContainsKey(connectionString))
            return;

        const string ddl = """
            CREATE TABLE IF NOT EXISTS workflow.workflow_attachment_signatures (
                id uuid PRIMARY KEY,
                workflow_id uuid NOT NULL,
                instance_id uuid NOT NULL,
                activity_id varchar(255) NOT NULL,
                user_id uuid NOT NULL,
                attachment_id uuid NOT NULL,
                item_id uuid NOT NULL,
                signed_at_utc timestamptz NOT NULL DEFAULT now()
            );
            CREATE INDEX IF NOT EXISTS ix_workflow_attachment_signatures_instance
                ON workflow.workflow_attachment_signatures (instance_id, activity_id, user_id);
            """;
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(ddl, connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        SignatureTableEnsured[connectionString] = true;
    }

    /// <summary>The attachment's PDF bytes (only PDFs can be signed).</summary>
    private async Task<byte[]> LoadAsPdfAsync(Guid tenantId, AttachmentRow attachment, CancellationToken cancellationToken)
    {
        var file = await _itemQuery.OpenItemFileAsync(attachment.RepositoryId, tenantId, attachment.ItemId, cancellationToken)
            ?? throw new WorkflowAttachmentEditException(WorkflowAttachmentEditError.NotFound, "The attachment's file was not found.");

        await using (file.Stream)
        {
            using var buffer = new MemoryStream();
            await file.Stream.CopyToAsync(buffer, cancellationToken);
            return buffer.ToArray();
        }
    }

    /// <summary>
    /// Signing needs a PDF on the request. Without one there is nothing to sign, so the
    /// "sign before acting" rule doesn't apply (otherwise the step could never move on).
    /// </summary>
    private async Task<bool> HasPdfAttachmentAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        var suffix = workflowId.ToString("N")[..8];
        var sql = $"""
            SELECT 1 FROM workflow.workflow_attachments_{suffix}
            WHERE workflow_instance_id = @InstanceId AND is_deleted = false
              AND item_id IS NOT NULL AND LOWER(file_name) LIKE '%.pdf'
            LIMIT 1;
            """;
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        try
        {
            return await cmd.ExecuteScalarAsync(cancellationToken) != null;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return false;
        }
    }

    /// <summary>"REQ-4_v2.pdf" → "REQ-4.pdf" (the archive picks the next version).</summary>
    private static string SignedFileName(string fileName)
        => Path.GetFileNameWithoutExtension(BaseFileName(fileName)) + ".pdf";

    private static HashSet<string> ReadIdList(JsonElement settings, string name)
    {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!settings.TryGetProperty(name, out var arr) || arr.ValueKind != JsonValueKind.Array)
            return ids;
        foreach (var entry in arr.EnumerateArray())
        {
            var id = entry.ValueKind == JsonValueKind.Object ? ReadIdString(entry, "id") : ScalarToString(entry);
            if (!string.IsNullOrWhiteSpace(id))
                ids.Add(id.Trim());
        }
        return ids;
    }

    private sealed record SignerActivity(string ActivityId, DateTime TaskCreatedAt);
}
