using Npgsql;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure;

internal sealed class RepositoryStageRow
{
    public Guid Id { get; init; }
    public Guid TenantId { get; init; }
    public Guid RepositoryId { get; init; }
    public Guid StorageProviderId { get; init; }
    public string? FilePath { get; init; }
    public string? FileName { get; init; }
    public string? FileType { get; init; }
    public int? FileSize { get; init; }
    public string StageStatus { get; init; } = "Pending";
    public string? Status { get; init; }
    public Guid? PromotedItemId { get; init; }
    public DateTime CreatedAtUtc { get; init; }
    public DateTime? ModifiedAtUtc { get; init; }
    public Guid? CreatedBy { get; init; }
    public Guid? ModifiedBy { get; init; }
    public bool IsDeleted { get; init; }
    public string? OcrJson { get; init; }
    public string? OcrText { get; init; }
    public string? SummaryJson { get; init; }
    public Dictionary<string, string> FieldValues { get; init; } = new(StringComparer.OrdinalIgnoreCase);
}

internal static class RepositoryStageStore
{
    // Physical (snake_case) column names -- compared against selectCols below, which are the
    // actual physical names read from information_schema, not the historical PascalCase form.
    private static readonly string[] CoreColumns =
    [
        "id", "tenant_id", "repository_id", "folder_id", "storage_provider_id",
        "file_path", "file_name", "file_type", "file_size", "total_pages",
        "stage_status", "status", "mail_id", "ocr_score", "ai_status",
        "ocr_text", "ocr_json", "summary_json", "promoted_item_id",
        "created_at_utc", "modified_at_utc", "created_by", "modified_by", "is_deleted"
    ];

    public static async Task<Guid> InsertAsync(
        NpgsqlConnection connection,
        RepositoryDetailDto repo,
        Guid tenantId,
        Guid repositoryId,
        Guid storageProviderId,
        string relativePath,
        string fileName,
        string? contentType,
        int? fileSize,
        IReadOnlyDictionary<string, string>? fieldValues,
        Guid? userId,
        CancellationToken cancellationToken,
        string stageStatus = "Uploaded",
        string status = "Pending")
    {
        var stageId = Guid.NewGuid();
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.StageTableName);
        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repo.StageTableName, cancellationToken);
        var allowedColumns = RepositoryItemFilterHelper.BuildFilterableColumns(repo, tableColumns);

        var columns = new List<string>();
        var values = new List<string>();
        var parameters = new List<NpgsqlParameter>();
        // Physical names (file_name) — logical "FileName" + field "Filename" both map here.
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void Add(string column, string param, object? value)
        {
            if (!RepositoryItemTableColumns.Has(tableColumns, column))
                return;
            if (!used.Add(RepositorySqlHelper.ToPhysicalName(column)))
                return;

            columns.Add(RepositorySqlHelper.ColumnRef(column));
            values.Add(param);
            parameters.Add(new NpgsqlParameter(param, value ?? DBNull.Value));
        }

        Add("Id", "@Id", stageId);
        Add("TenantId", "@TenantId", tenantId);
        Add("RepositoryId", "@RepositoryId", repositoryId);
        Add("StorageProviderId", "@StorageProviderId", storageProviderId);
        Add("FilePath", "@FilePath", relativePath);
        Add("FileName", "@FileName", fileName);
        Add("FileType", "@FileType", contentType);
        Add("FileSize", "@FileSize", fileSize);
        Add("StageStatus", "@StageStatus", stageStatus);
        Add("Status", "@Status", status);
        Add("CreatedBy", "@CreatedBy", userId);

        var fieldIndex = 0;
        foreach (var (key, value) in fieldValues ?? new Dictionary<string, string>())
        {
            if (string.IsNullOrWhiteSpace(value))
                continue;
            if (RepositorySqlHelper.ReservedItemColumns.Contains(key))
                continue;
            if (!RepositoryItemFilterHelper.TryResolveFilterColumn(key, allowedColumns, repo, out var col))
                continue;

            var canonical = RepositoryItemTableColumns.TryGetCanonicalName(tableColumns, col, out var canonicalCol)
                ? canonicalCol
                : col;

            if (!RepositoryItemTableColumns.Has(tableColumns, canonical)
                || !used.Add(RepositorySqlHelper.ToPhysicalName(canonical)))
                continue;

            var param = $"@F{fieldIndex++}";
            columns.Add(RepositorySqlHelper.PhysicalColumnRef(canonical));
            values.Add(param);
            parameters.Add(new NpgsqlParameter(param, value));
        }

        var sql = $"""
            INSERT INTO {table} ({string.Join(", ", columns)})
            VALUES ({string.Join(", ", values)});
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        foreach (var p in parameters)
            cmd.Parameters.Add(p);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        return stageId;
    }

    public static async Task<RepositoryStageRow?> GetAsync(
        NpgsqlConnection connection,
        RepositoryDetailDto repo,
        Guid tenantId,
        Guid stageId,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.StageTableName);
        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repo.StageTableName, cancellationToken);
        var selectCols = tableColumns.OrderBy(c => c, StringComparer.OrdinalIgnoreCase).ToList();
        if (selectCols.Count == 0)
            return null;

        var sql = $"""
            SELECT {string.Join(", ", selectCols.Select(c => RepositorySqlHelper.ColumnRef(c)))}
            FROM {table}
            WHERE id = @Id AND tenant_id = @TenantId AND repository_id = @RepositoryId AND is_deleted = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", stageId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repo.Id);

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        var coreSet = new HashSet<string>(CoreColumns, StringComparer.OrdinalIgnoreCase);
        var fieldValues = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var values = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);

        for (var i = 0; i < selectCols.Count; i++)
        {
            // selectCols carries the physical (already-canonical) column name -- reused here
            // as the logical key too, since it's what the CoreColumns/GetXxx lookups below
            // are matched against case-insensitively regardless of underlying casing.
            var col = selectCols[i];
            var val = reader.IsDBNull(i) ? null : reader.GetValue(i);
            values[col] = val;
            if (!coreSet.Contains(col) && val != null)
                fieldValues[col] = Convert.ToString(val) ?? string.Empty;
        }

        // values' keys are the physical column names read straight from information_schema
        // (see selectCols above) -- reserved columns are always lowercase snake_case since
        // this table is only ever created by StaticRepositoryProvisioner's BuildStageTableScript.
        return new RepositoryStageRow
        {
            Id = GetGuid(values, "id"),
            TenantId = GetGuid(values, "tenant_id"),
            RepositoryId = GetGuid(values, "repository_id"),
            StorageProviderId = GetGuid(values, "storage_provider_id"),
            FilePath = GetString(values, "file_path"),
            FileName = GetString(values, "file_name"),
            FileType = GetString(values, "file_type"),
            FileSize = GetInt(values, "file_size"),
            StageStatus = GetString(values, "stage_status") ?? "Pending",
            Status = GetString(values, "status"),
            PromotedItemId = GetNullableGuid(values, "promoted_item_id"),
            CreatedAtUtc = GetDateTime(values, "created_at_utc") ?? DateTime.UtcNow,
            ModifiedAtUtc = GetDateTime(values, "modified_at_utc"),
            CreatedBy = GetNullableGuid(values, "created_by"),
            ModifiedBy = GetNullableGuid(values, "modified_by"),
            IsDeleted = GetBool(values, "is_deleted"),
            OcrJson = GetString(values, "ocr_json"),
            OcrText = GetString(values, "ocr_text"),
            SummaryJson = GetString(values, "summary_json"),
            FieldValues = fieldValues
        };
    }

    public static async Task UpdateFieldsAsync(
        NpgsqlConnection connection,
        RepositoryDetailDto repo,
        Guid tenantId,
        Guid stageId,
        IReadOnlyDictionary<string, string> fieldValues,
        string? status,
        string? stageStatus,
        string? ocrResult,
        Guid? userId,
        CancellationToken cancellationToken,
        string? ocrText = null)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.StageTableName);
        var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repo.StageTableName, cancellationToken);
        var allowedColumns = RepositoryItemFilterHelper.BuildFilterableColumns(repo, tableColumns);
        var updates = new List<string>();
        var parameters = new List<NpgsqlParameter>
        {
            new("@Id", stageId),
            new("@TenantId", tenantId),
            new("@RepositoryId", repo.Id)
        };

        var index = 0;
        var usedColumns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in fieldValues)
        {
            if (string.IsNullOrWhiteSpace(value))
                continue;
            if (RepositorySqlHelper.ReservedItemColumns.Contains(key))
                continue;
            if (!RepositoryItemFilterHelper.TryResolveFilterColumn(key, allowedColumns, repo, out var col))
                continue;
            var canonical = RepositoryItemTableColumns.TryGetCanonicalName(tableColumns, col, out var canonicalCol)
                ? canonicalCol
                : col;
            if (!RepositoryItemTableColumns.Has(tableColumns, canonical))
                continue;

            var physical = RepositorySqlHelper.ToPhysicalName(canonical);
            if (!usedColumns.Add(physical))
                continue;

            var coerced = RepositoryFieldValueCoercion.TryCoerce(repo.Fields, canonical, value) ?? value;
            // A date/number column cannot take a raw text parameter. Skip that field instead of failing the whole stage update.
            if (coerced is string && IsTypedRepositoryField(repo, canonical))
                continue;

            var param = $"@U{index++}";
            updates.Add($"{RepositorySqlHelper.PhysicalColumnRef(canonical)} = {param}");
            parameters.Add(RepositoryFieldValueCoercion.CreateParameter(param, coerced));
        }

        if (!string.IsNullOrWhiteSpace(status) && RepositoryItemTableColumns.Has(tableColumns, "Status"))
            updates.Add("status = @Status");
        if (!string.IsNullOrWhiteSpace(stageStatus) && RepositoryItemTableColumns.Has(tableColumns, "StageStatus"))
            updates.Add("stage_status = @StageStatus");
        if (!string.IsNullOrWhiteSpace(ocrResult) && RepositoryItemTableColumns.Has(tableColumns, "OcrJson"))
            updates.Add("ocr_json = @OcrJson");
        if (!string.IsNullOrWhiteSpace(ocrText) && RepositoryItemTableColumns.Has(tableColumns, "OcrText"))
            updates.Add("ocr_text = @OcrText");

        updates.Add("modified_at_utc = now()");
        if (RepositoryItemTableColumns.Has(tableColumns, "ModifiedBy"))
            updates.Add("modified_by = @ModifiedBy");

        if (!string.IsNullOrWhiteSpace(status))
            parameters.Add(new NpgsqlParameter("@Status", status));
        if (!string.IsNullOrWhiteSpace(stageStatus))
            parameters.Add(new NpgsqlParameter("@StageStatus", stageStatus));
        if (!string.IsNullOrWhiteSpace(ocrResult))
            parameters.Add(new NpgsqlParameter("@OcrJson", ocrResult));
        if (!string.IsNullOrWhiteSpace(ocrText))
            parameters.Add(new NpgsqlParameter("@OcrText", ocrText));
        parameters.Add(new NpgsqlParameter("@ModifiedBy", (object?)userId ?? DBNull.Value));

        var sql = $"""
            UPDATE {table}
            SET {string.Join(", ", updates)}
            WHERE id = @Id AND tenant_id = @TenantId AND repository_id = @RepositoryId AND is_deleted = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        foreach (var p in parameters)
            cmd.Parameters.Add(p);

        try
        {
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException) when (index > 0)
        {
            // One typed column (date/number) must not drop every metadata value.
            await UpdateFieldsOneByOneAsync(
                connection,
                table,
                stageId,
                tenantId,
                repo,
                fieldValues,
                tableColumns,
                allowedColumns,
                status,
                stageStatus,
                ocrResult,
                ocrText,
                userId,
                cancellationToken);
        }
    }

    private static async Task UpdateFieldsOneByOneAsync(
        NpgsqlConnection connection,
        string table,
        Guid stageId,
        Guid tenantId,
        RepositoryDetailDto repo,
        IReadOnlyDictionary<string, string> fieldValues,
        HashSet<string> tableColumns,
        HashSet<string> allowedColumns,
        string? status,
        string? stageStatus,
        string? ocrResult,
        string? ocrText,
        Guid? userId,
        CancellationToken cancellationToken)
    {
        var usedColumns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in fieldValues)
        {
            if (string.IsNullOrWhiteSpace(value) || RepositorySqlHelper.ReservedItemColumns.Contains(key))
                continue;
            if (!RepositoryItemFilterHelper.TryResolveFilterColumn(key, allowedColumns, repo, out var col))
                continue;

            var canonical = RepositoryItemTableColumns.TryGetCanonicalName(tableColumns, col, out var canonicalCol)
                ? canonicalCol
                : col;
            if (!RepositoryItemTableColumns.Has(tableColumns, canonical))
                continue;

            var physical = RepositorySqlHelper.ToPhysicalName(canonical);
            if (!usedColumns.Add(physical))
                continue;

            var coerced = RepositoryFieldValueCoercion.TryCoerce(repo.Fields, canonical, value) ?? value;
            if (coerced is string && IsTypedRepositoryField(repo, canonical))
                continue;

            var sql = $"""
                UPDATE {table}
                SET {RepositorySqlHelper.PhysicalColumnRef(canonical)} = @Value,
                    modified_at_utc = now()
                WHERE id = @Id AND tenant_id = @TenantId AND repository_id = @RepositoryId AND is_deleted = false;
                """;
            try
            {
                await using var cmd = new NpgsqlCommand(sql, connection);
                cmd.Parameters.Add(RepositoryFieldValueCoercion.CreateParameter("@Value", coerced));
                cmd.Parameters.AddWithValue("@Id", stageId);
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                cmd.Parameters.AddWithValue("@RepositoryId", repo.Id);
                await cmd.ExecuteNonQueryAsync(cancellationToken);
            }
            catch (PostgresException)
            {
                // Leave this column empty and keep the rest of the metadata.
            }
        }

        var tail = new List<string> { "modified_at_utc = now()" };
        if (!string.IsNullOrWhiteSpace(status) && RepositoryItemTableColumns.Has(tableColumns, "Status"))
            tail.Add("status = @Status");
        if (!string.IsNullOrWhiteSpace(stageStatus) && RepositoryItemTableColumns.Has(tableColumns, "StageStatus"))
            tail.Add("stage_status = @StageStatus");
        if (!string.IsNullOrWhiteSpace(ocrResult) && RepositoryItemTableColumns.Has(tableColumns, "OcrJson"))
            tail.Add("ocr_json = @OcrJson");
        if (!string.IsNullOrWhiteSpace(ocrText) && RepositoryItemTableColumns.Has(tableColumns, "OcrText"))
            tail.Add("ocr_text = @OcrText");
        if (RepositoryItemTableColumns.Has(tableColumns, "ModifiedBy"))
            tail.Add("modified_by = @ModifiedBy");

        var tailSql = $"""
            UPDATE {table}
            SET {string.Join(", ", tail)}
            WHERE id = @Id AND tenant_id = @TenantId AND repository_id = @RepositoryId AND is_deleted = false;
            """;
        await using var tailCmd = new NpgsqlCommand(tailSql, connection);
        tailCmd.Parameters.AddWithValue("@Id", stageId);
        tailCmd.Parameters.AddWithValue("@TenantId", tenantId);
        tailCmd.Parameters.AddWithValue("@RepositoryId", repo.Id);
        if (!string.IsNullOrWhiteSpace(status))
            tailCmd.Parameters.AddWithValue("@Status", status);
        if (!string.IsNullOrWhiteSpace(stageStatus))
            tailCmd.Parameters.AddWithValue("@StageStatus", stageStatus);
        if (!string.IsNullOrWhiteSpace(ocrResult))
            tailCmd.Parameters.AddWithValue("@OcrJson", ocrResult);
        if (!string.IsNullOrWhiteSpace(ocrText))
            tailCmd.Parameters.AddWithValue("@OcrText", ocrText);
        tailCmd.Parameters.AddWithValue("@ModifiedBy", (object?)userId ?? DBNull.Value);
        await tailCmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static bool IsTypedRepositoryField(RepositoryDetailDto repo, string column)
    {
        var field = repo.Fields.FirstOrDefault(f =>
            string.Equals(f.SqlColumnName, column, StringComparison.OrdinalIgnoreCase));
        if (field == null)
            return false;

        return (field.DataType ?? "text").Trim().ToLowerInvariant() is
            "number" or "decimal" or "amount" or "int" or "integer" or "date" or "datetime"
            or "bit" or "bool" or "boolean";
    }

    /// <summary>
    /// Point a stage row at a replacement file (bulk upload: the TIFF was turned into a PDF).
    /// Only columns the stage table has are written.
    /// </summary>
    /// <summary>Stage status of a large upload whose chunks are still arriving (row exists, file does not).</summary>
    public const string UploadingStageStatus = "Uploading";

    /// <summary>Sets status / stage_status only (no field or OCR changes).</summary>
    /// <summary>Storage binding of the draft stored at <paramref name="filePath"/>, or null when no draft has it.</summary>
    public static async Task<Guid?> FindStorageProviderIdByPathAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        string filePath,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"""
            SELECT storage_provider_id FROM {table}
            WHERE tenant_id = @TenantId AND file_path = @FilePath
            ORDER BY is_deleted
            LIMIT 1;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@FilePath", filePath);
        return await cmd.ExecuteScalarAsync(cancellationToken) is Guid id ? id : null;
    }

    public static async Task SetStatusAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        Guid stageId,
        string status,
        string stageStatus,
        CancellationToken cancellationToken)
    {
        var columns = await RepositoryItemTableColumns.LoadAsync(connection, stageTableName, cancellationToken);
        var sets = new List<string> { "status = @Status", "stage_status = @StageStatus" };
        if (columns.Contains("modified_at_utc")) sets.Add("modified_at_utc = now()");

        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"UPDATE {table} SET {string.Join(", ", sets)} WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", stageId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Status", status);
        cmd.Parameters.AddWithValue("@StageStatus", stageStatus);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>
    /// Soft-deletes this user's large uploads that never finished and started before
    /// <paramref name="olderThanUtc"/>. Returns their file paths so storage leftovers can be removed.
    /// </summary>
    public static async Task<IReadOnlyList<string>> AbandonStaleUploadsAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        Guid repositoryId,
        Guid userId,
        DateTime olderThanUtc,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"""
            UPDATE {table}
            SET is_deleted = true, stage_status = 'Deleted', status = 'DELETED'
            WHERE tenant_id = @TenantId AND repository_id = @RepositoryId AND created_by = @CreatedBy
              AND is_deleted = false AND stage_status = '{UploadingStageStatus}' AND created_at_utc < @OlderThan
            RETURNING file_path;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@CreatedBy", userId);
        cmd.Parameters.AddWithValue("@OlderThan", olderThanUtc);

        var paths = new List<string>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!reader.IsDBNull(0))
                paths.Add(reader.GetString(0));
        }

        return paths;
    }

    public static async Task UpdateFileAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        Guid stageId,
        string filePath,
        string fileName,
        string contentType,
        int? fileSize,
        int? totalPages,
        CancellationToken cancellationToken)
    {
        var columns = await RepositoryItemTableColumns.LoadAsync(connection, stageTableName, cancellationToken);
        var sets = new List<string> { "file_path = @FilePath", "file_name = @FileName" };
        if (columns.Contains("file_type")) sets.Add("file_type = @FileType");
        if (columns.Contains("file_size")) sets.Add("file_size = @FileSize");
        if (columns.Contains("total_pages") && totalPages is > 0) sets.Add("total_pages = @TotalPages");
        if (columns.Contains("modified_at_utc")) sets.Add("modified_at_utc = now()");

        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"UPDATE {table} SET {string.Join(", ", sets)} WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", stageId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@FilePath", filePath);
        cmd.Parameters.AddWithValue("@FileName", fileName);
        cmd.Parameters.AddWithValue("@FileType", contentType);
        cmd.Parameters.AddWithValue("@FileSize", (object?)fileSize ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@TotalPages", (object?)totalPages ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public static async Task MarkArchivedAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        Guid stageId,
        Guid promotedItemId,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"""
            UPDATE {table}
            SET promoted_item_id = @PromotedItemId,
                stage_status = 'Archived',
                status = 'ARCHIVED',
                modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", stageId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@PromotedItemId", promotedItemId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Soft-delete a stage row (removed from upload/index lists).</summary>
    public static async Task<bool> SoftDeleteAsync(
        NpgsqlConnection connection,
        string stageTableName,
        Guid tenantId,
        Guid stageId,
        Guid? userId,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(stageTableName);
        var sql = $"""
            UPDATE {table}
            SET is_deleted = true,
                stage_status = 'Deleted',
                status = 'DELETED',
                modified_at_utc = now(),
                modified_by = COALESCE(@ModifiedBy, modified_by)
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", stageId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@ModifiedBy", (object?)userId ?? DBNull.Value);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    public static async Task<(IReadOnlyList<RepositoryStageRow> Items, int Total)> ListAsync(
        NpgsqlConnection connection,
        RepositoryDetailDto repo,
        Guid tenantId,
        Guid indexedByUserId,
        bool includeDeleted,
        int skip,
        int take,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.StageTableName);
        var where = includeDeleted
            ? "tenant_id = @TenantId AND repository_id = @RepositoryId AND created_by = @CreatedBy"
            // Large uploads still in progress are listed too (status Uploading, no file yet), so a draft
            // does not disappear when the user leaves the page before the upload finishes.
            : "tenant_id = @TenantId AND repository_id = @RepositoryId AND created_by = @CreatedBy AND is_deleted = false AND COALESCE(status, '') <> 'ARCHIVED'";

        var countSql = $"SELECT COUNT(*) FROM {table} WHERE {where};";
        await using var countCmd = new NpgsqlCommand(countSql, connection);
        countCmd.Parameters.AddWithValue("@TenantId", tenantId);
        countCmd.Parameters.AddWithValue("@RepositoryId", repo.Id);
        countCmd.Parameters.AddWithValue("@CreatedBy", indexedByUserId);
        var total = Convert.ToInt32(await countCmd.ExecuteScalarAsync(cancellationToken));

        var sql = $"""
            SELECT id
            FROM {table}
            WHERE {where}
            ORDER BY created_at_utc DESC
            OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY;
            """;

        var ids = new List<Guid>();
        await using (var listCmd = new NpgsqlCommand(sql, connection))
        {
            listCmd.Parameters.AddWithValue("@TenantId", tenantId);
            listCmd.Parameters.AddWithValue("@RepositoryId", repo.Id);
            listCmd.Parameters.AddWithValue("@CreatedBy", indexedByUserId);
            listCmd.Parameters.AddWithValue("@Skip", Math.Max(skip, 0));
            listCmd.Parameters.AddWithValue("@Take", Math.Max(take, 1));
            await using var reader = await listCmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                ids.Add(reader.GetGuid(0));
        }

        var items = new List<RepositoryStageRow>();
        foreach (var id in ids)
        {
            var row = await GetAsync(connection, repo, tenantId, id, cancellationToken);
            if (row != null)
                items.Add(row);
        }

        return (items, total);
    }

    private static Guid GetGuid(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) && v is Guid g ? g : Guid.Empty;

    private static Guid? GetNullableGuid(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) && v is Guid g ? g : null;

    private static string? GetString(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) ? Convert.ToString(v) : null;

    private static int? GetInt(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) && v != null && int.TryParse(v.ToString(), out var n) ? n : null;

    private static DateTime? GetDateTime(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) && v is DateTime dt ? dt : null;

    private static bool GetBool(IReadOnlyDictionary<string, object?> values, string key) =>
        values.TryGetValue(key, out var v) && v is bool b && b;
}
