using Npgsql;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

internal sealed class RetentionPurgeCounts
{
    public int Purged { get; set; }
    public int Skipped { get; set; }
    public int Failed { get; set; }
}

/// <summary>
/// The ONLY code that removes documents for good: rows retention put in the bin whose purge date has passed
/// (<c>is_deleted AND purge_after_utc &lt;= now</c>), or one archived/binned document an admin deletes now
/// (<see cref="PurgeItemNowAsync"/>); never on legal hold. Per document:
/// 1. skip (and log once) when it is in a workflow, has a sign request, or uses a storage other than EZOFIS;
/// 2. write <c>purge_started</c> to the history;
/// 3. delete the file, unless another row still uses the same file path (idempotent, safe to retry);
/// 4. in one transaction delete the row, its history-trigger copies, metadata history, timeline, comments and
///    related-document links, release stage rows, and close its approval; write <c>purged</c>;
/// 5. revoke its share links in the catalog.
/// A failure is logged and the document stays in the bin for the next day's run.
/// </summary>
internal sealed class RetentionPurgeService
{
    public const string PurgeStarted = "purge_started";
    public const string Purged = "purged";
    public const string PurgeSkipped = "purge_skipped";
    public const string PurgeFailed = "purge_failed";

    private readonly Func<Guid, string, string, CancellationToken, Task> _deleteFile;
    private readonly Func<Guid, Guid, CancellationToken, Task> _revokeShares;

    /// <param name="deleteFile">(tenantId, relativePath, storageProviderCode) → deletes the stored file if it exists.</param>
    /// <param name="revokeShares">(tenantId, itemId) → revokes the item's share links in the catalog DB.</param>
    public RetentionPurgeService(
        Func<Guid, string, string, CancellationToken, Task> deleteFile,
        Func<Guid, Guid, CancellationToken, Task> revokeShares)
    {
        _deleteFile = deleteFile;
        _revokeShares = revokeShares;
    }

    public async Task<RetentionPurgeCounts> PurgeFolderAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        RepositoryDetailDto repository,
        Guid runId,
        DateTimeOffset now,
        int limit,
        CancellationToken cancellationToken)
    {
        var counts = new RetentionPurgeCounts();
        if (!RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            return counts;
        var columns = await RetentionEvaluator.LoadColumnTypesAsync(connection, repository.ItemsTableName, cancellationToken);
        if (!columns.ContainsKey("purge_after_utc"))
            return counts; // retention never touched this folder

        var table = RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName);
        var candidates = new List<(Guid Id, string? FileName, string? FilePath, Guid? WorkflowId)>();
        await using (var cmd = new NpgsqlCommand($"""
            SELECT id, file_name, {(columns.ContainsKey("file_path") ? "file_path" : "NULL::text")},
                   {(columns.ContainsKey("workflow_instance_id") ? "workflow_instance_id" : "NULL::uuid")}
            FROM {table}
            WHERE repository_id = @RepositoryId AND tenant_id = @TenantId
              AND is_deleted = true AND purge_after_utc IS NOT NULL AND purge_after_utc <= @Now AND legal_hold = false
            ORDER BY purge_after_utc, id
            LIMIT @Limit;
            """, connection))
        {
            cmd.Parameters.AddWithValue("@RepositoryId", repository.Id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Now", now);
            cmd.Parameters.AddWithValue("@Limit", Math.Clamp(limit, 1, 1000));
            await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await r.ReadAsync(cancellationToken))
                candidates.Add((r.GetGuid(0), r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? null : r.GetString(2), r.IsDBNull(3) ? null : r.GetGuid(3)));
        }

        if (candidates.Count == 0)
            return counts;

        var tables = await ExistingTablesAsync(connection, repository, cancellationToken);
        var provider = string.IsNullOrWhiteSpace(repository.StorageProviderCode) ? "EZOFIS" : repository.StorageProviderCode!;

        foreach (var item in candidates)
        {
            var reason = item.WorkflowId != null ? "The document is part of a workflow."
                : tables.Contains("SignRequests") && await HasSignRequestAsync(connection, tenantId, item.Id, cancellationToken) ? "The document has a sign request."
                : !string.IsNullOrWhiteSpace(item.FilePath) && !string.Equals(provider, "EZOFIS", StringComparison.OrdinalIgnoreCase) ? $"Storage '{provider}' cannot be cleaned up by retention."
                : null;
            if (reason != null)
            {
                counts.Skipped++;
                if (!await LoggedAsync(connection, tenantId, item.Id, PurgeSkipped, cancellationToken))
                    await AuditAsync(connection, null, tenantId, repository.Id, item.Id, item.FileName, PurgeSkipped, runId, new { reason }, cancellationToken);
                continue;
            }

            try
            {
                await AuditAsync(connection, null, tenantId, repository.Id, item.Id, item.FileName, PurgeStarted, runId,
                    new { filePath = item.FilePath, provider }, cancellationToken);

                var fileDeleted = false;
                if (!string.IsNullOrWhiteSpace(item.FilePath)
                    && !await FileStillUsedAsync(connection, repository, tables, item.Id, item.FilePath!, cancellationToken))
                {
                    await _deleteFile(tenantId, item.FilePath!, provider, cancellationToken);
                    fileDeleted = true;
                }

                await DeleteRowsAsync(connection, tenantId, repository, tables, item.Id, item.FileName, runId, fileDeleted, cancellationToken);
                counts.Purged++;
                await _revokeShares(tenantId, item.Id, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                counts.Failed++;
                await AuditAsync(connection, null, tenantId, repository.Id, item.Id, item.FileName, PurgeFailed, runId,
                    new { error = ex.GetType().Name + ": " + ex.Message }, cancellationToken);
            }
        }

        return counts;
    }

    /// <summary>
    /// An admin's "Delete permanently" on one archived or binned document, right now, with the same steps and
    /// safety checks as the daily removal (legal hold, workflow, sign request, other storage). Returns
    /// (purged | held | skipped | not_found | failed, message).
    /// </summary>
    public async Task<(string Outcome, string? Message)> PurgeItemNowAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        RepositoryDetailDto repository,
        Guid itemId,
        Guid? userId,
        CancellationToken cancellationToken)
    {
        const string notFound = "The document is not archived or in the bin.";
        if (!RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            return ("not_found", notFound);
        var columns = await RetentionEvaluator.LoadColumnTypesAsync(connection, repository.ItemsTableName, cancellationToken);
        if (!columns.ContainsKey("purge_after_utc"))
            return ("not_found", notFound);

        var table = RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName);
        (string? FileName, string? FilePath, Guid? WorkflowId, bool Hold)? item = null;
        await using (var cmd = new NpgsqlCommand($"""
            SELECT file_name, {(columns.ContainsKey("file_path") ? "file_path" : "NULL::text")},
                   {(columns.ContainsKey("workflow_instance_id") ? "workflow_instance_id" : "NULL::uuid")}, legal_hold
            FROM {table}
            WHERE id = @ItemId AND repository_id = @RepositoryId AND tenant_id = @TenantId
              AND ((is_deleted = true AND purge_after_utc IS NOT NULL) OR (is_deleted = false AND archived_at_utc IS NOT NULL));
            """, connection))
        {
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@RepositoryId", repository.Id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
            if (await r.ReadAsync(cancellationToken))
                item = (r.IsDBNull(0) ? null : r.GetString(0), r.IsDBNull(1) ? null : r.GetString(1),
                    r.IsDBNull(2) ? null : r.GetGuid(2), !r.IsDBNull(3) && r.GetBoolean(3));
        }

        if (item is not { } found)
            return ("not_found", notFound);
        if (found.Hold)
            return ("held", "The document is on legal hold. Release the hold first.");

        var tables = await ExistingTablesAsync(connection, repository, cancellationToken);
        var provider = string.IsNullOrWhiteSpace(repository.StorageProviderCode) ? "EZOFIS" : repository.StorageProviderCode!;
        var reason = found.WorkflowId != null ? "The document is part of a workflow."
            : tables.Contains("SignRequests") && await HasSignRequestAsync(connection, tenantId, itemId, cancellationToken) ? "The document has a sign request."
            : !string.IsNullOrWhiteSpace(found.FilePath) && !string.Equals(provider, "EZOFIS", StringComparison.OrdinalIgnoreCase) ? $"Storage '{provider}' cannot be cleaned up by retention."
            : null;
        if (reason != null)
        {
            await AuditAsync(connection, null, tenantId, repository.Id, itemId, found.FileName, PurgeSkipped, null, new { reason }, cancellationToken, userId);
            return ("skipped", reason);
        }

        try
        {
            await AuditAsync(connection, null, tenantId, repository.Id, itemId, found.FileName, PurgeStarted, null,
                new { filePath = found.FilePath, provider }, cancellationToken, userId);
            var fileDeleted = false;
            if (!string.IsNullOrWhiteSpace(found.FilePath)
                && !await FileStillUsedAsync(connection, repository, tables, itemId, found.FilePath!, cancellationToken))
            {
                await _deleteFile(tenantId, found.FilePath!, provider, cancellationToken);
                fileDeleted = true;
            }

            await DeleteRowsAsync(connection, tenantId, repository, tables, itemId, found.FileName, null, fileDeleted, cancellationToken,
                userId, allowArchived: true);
            await _revokeShares(tenantId, itemId, cancellationToken);
            return ("purged", null);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await AuditAsync(connection, null, tenantId, repository.Id, itemId, found.FileName, PurgeFailed, null,
                new { error = ex.GetType().Name + ": " + ex.Message }, cancellationToken, userId);
            return ("failed", "The document could not be deleted. See History for details.");
        }
    }

    private static async Task DeleteRowsAsync(
        NpgsqlConnection connection, Guid tenantId, RepositoryDetailDto repository, HashSet<string> tables,
        Guid itemId, string? fileName, Guid? runId, bool fileDeleted, CancellationToken cancellationToken,
        Guid? userId = null, bool allowArchived = false)
    {
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        async Task ExecAsync(string sql)
        {
            await using var cmd = new NpgsqlCommand(sql, connection, tx);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repository.Id);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        // Row first: its DELETE trigger copies it into _history, which is cleared right after, in the same transaction.
        await ExecAsync($"""
            DELETE FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)}
            WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId AND legal_hold = false
              AND {(allowArchived ? "(is_deleted = true OR archived_at_utc IS NOT NULL)" : "is_deleted = true")};
            """);
        var history = RepositorySqlHelper.HistoryTableName(repository.Id);
        if (tables.Contains(history))
            await ExecAsync($"DELETE FROM repository.{history} WHERE id = @ItemId;");
        if (tables.Contains("ItemMetadataHistory"))
            await ExecAsync("""DELETE FROM repository."ItemMetadataHistory" WHERE "ItemId" = @ItemId AND "TenantId" = @TenantId;""");
        if (tables.Contains("ItemTimelineEvents"))
            await ExecAsync("""DELETE FROM repository."ItemTimelineEvents" WHERE "ItemId" = @ItemId AND "TenantId" = @TenantId;""");
        if (tables.Contains("ItemComments"))
            await ExecAsync("""DELETE FROM repository."ItemComments" WHERE "ItemId" = @ItemId AND "TenantId" = @TenantId;""");
        if (tables.Contains("ItemRelatedDocuments"))
            await ExecAsync("""DELETE FROM repository."ItemRelatedDocuments" WHERE "TenantId" = @TenantId AND ("ItemId" = @ItemId OR "RelatedItemId" = @ItemId);""");
        if (tables.Contains(repository.StageTableName + ":promoted_item_id"))
            await ExecAsync($"UPDATE repository.{repository.StageTableName} SET is_deleted = true WHERE promoted_item_id = @ItemId;");
        await ExecAsync("""
            UPDATE repository."RetentionApprovals" SET "Status" = 'done'
            WHERE "ItemId" = @ItemId AND "TenantId" = @TenantId AND "Status" = 'approved';
            """);
        await AuditAsync(connection, tx, tenantId, repository.Id, itemId, fileName, Purged, runId, new { fileDeleted }, cancellationToken, userId);
        await tx.CommitAsync(cancellationToken);
    }

    /// <summary>Another live row (any version, or a stage row) still pointing at the same stored file.</summary>
    private static async Task<bool> FileStillUsedAsync(
        NpgsqlConnection connection, RepositoryDetailDto repository, HashSet<string> tables, Guid itemId, string filePath, CancellationToken cancellationToken)
    {
        var sql = $"SELECT 1 FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)} WHERE file_path = @Path AND id <> @ItemId LIMIT 1";
        if (tables.Contains(repository.StageTableName + ":file_path"))
            sql = $"({sql}) UNION ALL (SELECT 1 FROM repository.{repository.StageTableName} WHERE file_path = @Path AND is_deleted = false LIMIT 1)";
        await using var cmd = new NpgsqlCommand(sql + ";", connection);
        cmd.Parameters.AddWithValue("@Path", filePath);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private static async Task<bool> HasSignRequestAsync(NpgsqlConnection connection, Guid tenantId, Guid itemId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""SELECT 1 FROM repository."SignRequests" WHERE "ItemId" = @ItemId AND "TenantId" = @TenantId LIMIT 1;""", connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    /// <summary>Tables in schema repository, plus "stage_table:column" markers for the stage columns used here.</summary>
    private static async Task<HashSet<string>> ExistingTablesAsync(NpgsqlConnection connection, RepositoryDetailDto repository, CancellationToken cancellationToken)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        await using (var cmd = new NpgsqlCommand("SELECT table_name FROM information_schema.tables WHERE table_schema = 'repository';", connection))
        await using (var r = await cmd.ExecuteReaderAsync(cancellationToken))
            while (await r.ReadAsync(cancellationToken))
                set.Add(r.GetString(0));

        if (RepositorySqlHelper.IsValidStageTableName(repository.StageTableName) && set.Contains(repository.StageTableName))
        {
            await using var cmd = new NpgsqlCommand("""
                SELECT column_name FROM information_schema.columns
                WHERE table_schema = 'repository' AND table_name = @T AND column_name IN ('promoted_item_id', 'file_path', 'is_deleted');
                """, connection);
            cmd.Parameters.AddWithValue("@T", repository.StageTableName);
            var cols = new List<string>();
            await using (var r = await cmd.ExecuteReaderAsync(cancellationToken))
                while (await r.ReadAsync(cancellationToken))
                    cols.Add(r.GetString(0));
            if (cols.Contains("is_deleted"))
                foreach (var c in cols.Where(c => c != "is_deleted"))
                    set.Add(repository.StageTableName + ":" + c);
        }

        return set;
    }

    private static async Task<bool> LoggedAsync(NpgsqlConnection connection, Guid tenantId, Guid itemId, string eventName, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM repository."RetentionAudit" WHERE "TenantId" = @TenantId AND "ItemId" = @ItemId AND "Event" = @Event LIMIT 1;
            """, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@Event", eventName);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private static Task AuditAsync(
        NpgsqlConnection connection, NpgsqlTransaction? tx, Guid tenantId, Guid repositoryId, Guid itemId, string? fileName,
        string eventName, Guid? runId, object details, CancellationToken cancellationToken, Guid? userId = null) =>
        RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, eventName, userId, ItemId: itemId, ItemName: fileName, RunId: runId, Details: details), cancellationToken);
}
