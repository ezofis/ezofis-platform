using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Tenant data tables (workflow.data_tables / data_table_rows / data_table_access).
/// Access: tenant admin and creator have full rights; everyone else gets what the access list grants,
/// matched by user id or by one of the user's groups. Synced tables (OneDrive, QuickBooks) can also
/// be edited: a sync only replaces or updates the rows that came from the source (source_data set).
/// </summary>
public sealed partial class DataTableService : IDataTableService
{
    private const int QuickBooksMaxResults = 1000;
    private const int SapMaxResults = 500;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly DataTablePermissionsDto Full = new(true, true, true, true, true);
    private static readonly DataTablePermissionsDto None = new(false, false, false, false, false);

    private readonly ITenantContext _tenantContext;
    private readonly IConnectorOAuthService _connectors;
    private readonly DataTableWebhookRegistry _webhooks;
    private readonly IHttpClientFactory _httpClientFactory;

    public DataTableService(
        ITenantContext tenantContext,
        IConnectorOAuthService connectors,
        DataTableWebhookRegistry webhooks,
        IHttpClientFactory httpClientFactory)
    {
        _tenantContext = tenantContext;
        _connectors = connectors;
        _webhooks = webhooks;
        _httpClientFactory = httpClientFactory;
    }

    // ── Webhooks ──────────────────────────────────────────────────────────────

    public async Task<int> SyncFromSourceEventAsync(
        Guid tenantId, string sourceType, string accountId, IReadOnlyCollection<string> entities,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT id, source_type, source_config_json, sync_interval_minutes, created_by
            FROM workflow.data_tables
            WHERE tenant_id = @TenantId AND is_deleted = false AND source_type = @SourceType;
            """;
        var candidates = new List<(Guid Id, DataTableSourceDto Source, Guid? CreatedBy)>();
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@SourceType", sourceType);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var source = ParseSource(reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2), reader.GetInt32(3));
                candidates.Add((reader.GetGuid(0), source, reader.IsDBNull(4) ? null : reader.GetGuid(4)));
            }
        }

        // Only tables set to add new records automatically, reading a changed record type, from this account.
        var accounts = new Dictionary<Guid, string?>();
        var synced = 0;
        foreach (var (id, source, createdBy) in candidates)
        {
            if (source.SyncMode != DataTableSyncModes.New || source.ConnectorId is not { } connectorId)
                continue;
            if (entities.Count > 0 && !entities.Contains(source.Entity ?? string.Empty, StringComparer.OrdinalIgnoreCase))
                continue;
            if (!accounts.TryGetValue(connectorId, out var account))
                accounts[connectorId] = account = await _connectors.GetExternalAccountIdAsync(connectorId, cancellationToken);
            if (!string.Equals(account, accountId, StringComparison.Ordinal))
                continue;

            await SyncInternalAsync(connection, tenantId, id, createdBy ?? Guid.Empty, cancellationToken, throwOnError: false);
            synced++;
        }

        return synced;
    }

    /// <summary>After a QuickBooks table syncs, remember its company for this tenant so webhooks find it.</summary>
    private async Task RegisterWebhookAccountAsync(Guid tenantId, DataTableSourceDto source, CancellationToken cancellationToken)
    {
        if (source.Type != DataTableSourceTypes.QuickBooks || source.ConnectorId is not { } connectorId)
            return;
        try
        {
            var account = await _connectors.GetExternalAccountIdAsync(connectorId, cancellationToken);
            if (!string.IsNullOrWhiteSpace(account))
                await _webhooks.RegisterAsync(source.Type, account, tenantId, cancellationToken);
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            // Webhooks are a bonus on top of the timed sync: never fail a sync over them.
        }
    }

    // ── Tables ────────────────────────────────────────────────────────────────

    public async Task<IReadOnlyList<DataTableListItemDto>> ListAsync(
        Guid tenantId, DataTableCaller caller, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var groupIds = await LoadUserGroupIdsAsync(connection, caller.UserId, cancellationToken);
        var access = await LoadAllAccessAsync(connection, tenantId, cancellationToken);

        const string sql = """
            SELECT t.id, t.name, t.description, t.source_type, jsonb_array_length(t.columns_json),
                   t.row_count, t.last_synced_at_utc, t.modified_at_utc, t.created_by,
                   COALESCE(NULLIF(m."DisplayName", ''), m."Email"), COALESCE(NULLIF(c."DisplayName", ''), c."Email")
            FROM workflow.data_tables t
            LEFT JOIN users."Users" m ON m."Id" = t.modified_by
            LEFT JOIN users."Users" c ON c."Id" = t.created_by
            WHERE t.tenant_id = @TenantId AND t.is_deleted = false
            ORDER BY t.modified_at_utc DESC;
            """;
        var items = new List<DataTableListItemDto>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var id = reader.GetGuid(0);
            var sourceType = reader.GetString(3);
            var createdBy = reader.IsDBNull(8) ? (Guid?)null : reader.GetGuid(8);
            var permissions = Resolve(caller, createdBy, sourceType, access.GetValueOrDefault(id) ?? [], groupIds);
            if (!permissions.CanView)
                continue;

            items.Add(new DataTableListItemDto(
                id,
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                sourceType,
                reader.GetInt32(4),
                reader.GetInt32(5),
                reader.IsDBNull(6) ? null : reader.GetDateTime(6),
                reader.GetDateTime(7),
                reader.IsDBNull(9) ? null : reader.GetString(9),
                reader.IsDBNull(10) ? null : reader.GetString(10),
                permissions));
        }

        return items;
    }

    public async Task<DataTableDto?> GetAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanView)
            throw new DataTableForbiddenException("You don't have access to this table.");
        return table;
    }

    public async Task<DataTableDto> CreateAsync(
        Guid tenantId, DataTableCaller caller, DataTableUpsertDto request, CancellationToken cancellationToken = default)
    {
        var (columns, source) = Validate(request);
        await using var connection = await OpenAsync(cancellationToken);
        var id = Guid.NewGuid();
        var now = DateTime.UtcNow;

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        const string sql = """
            INSERT INTO workflow.data_tables
                (id, tenant_id, name, description, columns_json, source_type, source_config_json,
                 sync_interval_minutes, row_count, created_by, created_at_utc, modified_by, modified_at_utc, is_deleted)
            VALUES
                (@Id, @TenantId, @Name, @Description, @Columns, @SourceType, @SourceConfig,
                 @SyncInterval, 0, @UserId, @Now, @UserId, @Now, false);
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            BindTable(cmd, request, columns, source);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.AddWithValue("@Now", now);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await SaveAccessAsync(connection, tx, id, request.Access, cancellationToken);
        await tx.CommitAsync(cancellationToken);

        if (DataTableSourceTypes.IsSynced(source.Type))
            await SyncInternalAsync(connection, tenantId, id, caller.UserId, cancellationToken, throwOnError: false);

        return (await LoadAsync(connection, tenantId, caller, id, cancellationToken))!;
    }

    public async Task<DataTableDto?> UpdateAsync(
        Guid tenantId, DataTableCaller caller, Guid id, DataTableUpsertDto request, CancellationToken cancellationToken = default)
    {
        var (columns, source) = Validate(request);
        await using var connection = await OpenAsync(cancellationToken);
        var existing = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (existing is null)
            return null;
        if (!existing.Permissions.CanManage)
            throw new DataTableForbiddenException("Only a tenant admin or the table's creator can change this table.");

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        const string sql = """
            UPDATE workflow.data_tables
            SET name = @Name, description = @Description, columns_json = @Columns, source_type = @SourceType,
                source_config_json = @SourceConfig, sync_interval_minutes = @SyncInterval,
                modified_by = @UserId, modified_at_utc = @Now
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            BindTable(cmd, request, columns, source);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.AddWithValue("@Now", DateTime.UtcNow);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await SaveAccessAsync(connection, tx, id, request.Access, cancellationToken);
        await tx.CommitAsync(cancellationToken);

        if (DataTableSourceTypes.IsSynced(source.Type))
            await SyncInternalAsync(connection, tenantId, id, caller.UserId, cancellationToken, throwOnError: false);

        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }

    public async Task<bool> DeleteAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var existing = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (existing is null)
            return false;
        if (!existing.Permissions.CanManage)
            throw new DataTableForbiddenException("Only a tenant admin or the table's creator can delete this table.");

        const string sql = """
            UPDATE workflow.data_tables
            SET is_deleted = true, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@UserId", caller.UserId);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    // ── Rows ──────────────────────────────────────────────────────────────────

    public async Task<DataTableRowPageDto?> ListRowsAsync(
        Guid tenantId, DataTableCaller caller, Guid id, DataTableRowQuery query, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanView)
            throw new DataTableForbiddenException("You don't have access to this table.");

        if (IsSyncDue(table))
            await SyncInternalAsync(connection, tenantId, id, caller.UserId, cancellationToken, throwOnError: false);

        var page = Math.Max(1, query.Page);
        var pageSize = Math.Clamp(query.PageSize, 1, 500);
        var search = string.IsNullOrWhiteSpace(query.Search) ? null : $"%{EscapeLike(query.Search.Trim())}%";
        var sortColumn = table.Columns.FirstOrDefault(c => c.Key == query.SortBy);
        var direction = query.SortDesc ? "DESC" : "ASC";
        var orderBy = sortColumn is null
            ? "r.created_at_utc DESC"
            : DataTableColumnTypes.IsNumeric(sortColumn.Type)
                ? $"CASE WHEN (r.data->>@SortKey) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data->>@SortKey)::numeric END {direction} NULLS LAST"
                : $"lower(r.data->>@SortKey) {direction} NULLS LAST";

        var where = "r.table_id = @TableId" + (search is null ? string.Empty : " AND r.data::text ILIKE @Search");
        var sql = $"""
            SELECT r.id, r.data::text, r.modified_at_utc, COALESCE(NULLIF(u."DisplayName", ''), u."Email"),
                   COUNT(*) OVER()
            FROM workflow.data_table_rows r
            LEFT JOIN users."Users" u ON u."Id" = r.modified_by
            WHERE {where}
            ORDER BY {orderBy}
            LIMIT @Limit OFFSET @Offset;
            """;
        var items = new List<DataTableRowDto>();
        var total = 0;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@TableId", id);
            if (search is not null) cmd.Parameters.AddWithValue("@Search", search);
            if (sortColumn is not null) cmd.Parameters.AddWithValue("@SortKey", sortColumn.Key);
            cmd.Parameters.AddWithValue("@Limit", pageSize);
            cmd.Parameters.AddWithValue("@Offset", (page - 1) * pageSize);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                total = (int)reader.GetInt64(4);
                items.Add(new DataTableRowDto(
                    reader.GetGuid(0),
                    ParseValues(reader.GetString(1)),
                    reader.GetDateTime(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3)));
            }
        }

        if (items.Count == 0 && page > 1)
            total = await CountRowsAsync(connection, id, search, cancellationToken);

        return new DataTableRowPageDto(items, total, page, pageSize);
    }

    public async Task<DataTableRowDto?> AddRowAsync(
        Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyDictionary<string, object?> values, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanAdd)
            throw new DataTableForbiddenException(DataTableSourceTypes.IsSynced(table.Source.Type)
                ? "Rows of a synced table come from its source and can't be added here."
                : "You don't have permission to add rows to this table.");

        var data = NormalizeRow(table.Columns, values);
        var rowId = Guid.NewGuid();
        const string sql = """
            INSERT INTO workflow.data_table_rows (id, table_id, data, created_by, created_at_utc, modified_by, modified_at_utc)
            VALUES (@Id, @TableId, @Data, @UserId, now(), @UserId, now());
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@Id", rowId);
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Data", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(data, JsonOptions));
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await TouchTableAsync(connection, id, caller.UserId, cancellationToken);
        return new DataTableRowDto(rowId, data, DateTime.UtcNow, null);
    }

    public async Task<DataTableRowDto?> UpdateRowAsync(
        Guid tenantId, DataTableCaller caller, Guid id, Guid rowId, IReadOnlyDictionary<string, object?> values, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanEdit)
            throw new DataTableForbiddenException(DataTableSourceTypes.IsSynced(table.Source.Type)
                ? "Rows of a synced table come from its source and can't be edited here."
                : "You don't have permission to edit rows in this table.");

        var data = NormalizeRow(table.Columns, values);
        const string sql = """
            UPDATE workflow.data_table_rows
            SET data = @Data, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @RowId AND table_id = @TableId;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@RowId", rowId);
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Data", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(data, JsonOptions));
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            if (await cmd.ExecuteNonQueryAsync(cancellationToken) == 0)
                return null;
        }

        await TouchTableAsync(connection, id, caller.UserId, cancellationToken);
        return new DataTableRowDto(rowId, data, DateTime.UtcNow, null);
    }

    public async Task<bool> DeleteRowsAsync(
        Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyList<Guid> rowIds, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return false;
        if (!table.Permissions.CanDelete)
            throw new DataTableForbiddenException(DataTableSourceTypes.IsSynced(table.Source.Type)
                ? "Rows of a synced table come from its source and can't be deleted here."
                : "You don't have permission to delete rows from this table.");
        if (rowIds.Count == 0)
            return true;

        const string sql = "DELETE FROM workflow.data_table_rows WHERE table_id = @TableId AND id = ANY(@Ids);";
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Ids", rowIds.ToArray());
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await TouchTableAsync(connection, id, caller.UserId, cancellationToken);
        return true;
    }

    // ── Sync and import ───────────────────────────────────────────────────────

    public async Task<DataTableSourcePreviewDto> PreviewSourceAsync(
        DataTableSourceDto source, CancellationToken cancellationToken = default)
    {
        var data = await ReadSourceAsync(NormalizeSource(source), cancellationToken);
        return ToPreview(data);
    }

    public Task<DataTableSourcePreviewDto> PreviewFileAsync(
        Stream content, string fileName, string? sheetName, CancellationToken cancellationToken = default) =>
        Task.FromResult(ToPreview(ReadFile(content, fileName, sheetName)));

    private const int PreviewSampleRows = 5;

    private static DataTableSourcePreviewDto ToPreview(SourceRecords data)
    {
        var fields = data.Fields
            .Select(f =>
            {
                var values = data.Rows.Select(r => r.Values.GetValueOrDefault(f)).ToList();
                var type = TabularFileReader.GuessType(values);
                return new DataTableSourceFieldDto(
                    f,
                    type,
                    values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v)),
                    type == "TABLE"
                        ? values.Take(200)
                            .SelectMany(v => ParseTable(v) ?? [])
                            .SelectMany(r => r.Keys)
                            .Distinct(StringComparer.Ordinal)
                            .ToList()
                        : null);
            })
            .ToList();
        var sampleRows = data.Rows.Take(PreviewSampleRows).Select(r => r.Values).ToList();
        return new DataTableSourcePreviewDto(fields, data.Rows.Count, sampleRows);
    }

    public async Task<DataTableDto?> SyncAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanView)
            throw new DataTableForbiddenException("You don't have access to this table.");
        if (!DataTableSourceTypes.IsSynced(table.Source.Type))
            throw new ArgumentException("This table isn't connected to an external source.");

        await SyncInternalAsync(connection, tenantId, id, caller.UserId, cancellationToken);
        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }

    public Task<DataTableImportResultDto?> ImportAsync(
        Guid tenantId, DataTableCaller caller, Guid id, DataTableImportRequestDto request, CancellationToken cancellationToken = default) =>
        ImportCoreAsync(tenantId, caller, id, request.Mapping, request.Mode, async ct =>
        {
            var source = NormalizeSource(request.Source);
            if (DataTableSourceTypes.IsByHand(source.Type))
                throw new ArgumentException("Choose a connection to import from.");
            return await ReadSourceAsync(source, ct);
        }, cancellationToken);

    public Task<DataTableImportResultDto?> ImportFileAsync(
        Guid tenantId, DataTableCaller caller, Guid id, Stream content, string fileName, string? sheetName,
        IReadOnlyList<DataTableFieldMapDto> mapping, string? mode, CancellationToken cancellationToken = default) =>
        ImportCoreAsync(tenantId, caller, id, mapping, mode, _ => Task.FromResult(ReadFile(content, fileName, sheetName)), cancellationToken);

    private async Task<DataTableImportResultDto?> ImportCoreAsync(
        Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyList<DataTableFieldMapDto>? requestMapping, string? requestMode,
        Func<CancellationToken, Task<SourceRecords>> read, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        var mode = string.Equals(requestMode, DataTableImportModes.Replace, StringComparison.OrdinalIgnoreCase)
            ? DataTableImportModes.Replace
            : DataTableImportModes.Append;
        if (!table.Permissions.CanAdd)
            throw new DataTableForbiddenException("You don't have permission to add rows to this table.");
        if (mode == DataTableImportModes.Replace && !table.Permissions.CanDelete)
            throw new DataTableForbiddenException("Replacing rows needs delete permission on this table.");

        var mapping = (requestMapping ?? [])
            .Where(m => !string.IsNullOrWhiteSpace(m.SourceField) && table.Columns.Any(c => c.Key == m.ColumnKey))
            .GroupBy(m => m.ColumnKey)
            .ToDictionary(g => g.Key, g => g.First().SourceField.Trim(), StringComparer.Ordinal);
        if (mapping.Count == 0)
            throw new ArgumentException("Map at least one column to a source field.");

        var data = await read(cancellationToken);
        var payloads = new List<string>(data.Rows.Count);
        var externalIds = new List<string?>(data.Rows.Count);
        var skipped = 0;
        foreach (var record in data.Rows)
        {
            var values = new Dictionary<string, object?>(StringComparer.Ordinal);
            var missingRequired = false;
            foreach (var column in table.Columns)
            {
                var raw = mapping.TryGetValue(column.Key, out var field) ? record.Values.GetValueOrDefault(field) : null;
                var typed = ToTyped(column, raw);
                if (typed is null && column.Required)
                    missingRequired = true;
                values[column.Key] = typed;
            }

            if (missingRequired || values.Values.All(v => v is null))
            {
                skipped++;
                continue;
            }

            payloads.Add(JsonSerializer.Serialize(values, JsonOptions));
            externalIds.Add(record.ExternalId);
        }

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        if (mode == DataTableImportModes.Replace)
        {
            await using var del = new NpgsqlCommand("DELETE FROM workflow.data_table_rows WHERE table_id = @TableId;", connection, tx);
            del.Parameters.AddWithValue("@TableId", id);
            await del.ExecuteNonQueryAsync(cancellationToken);
        }

        await InsertRowsAsync(connection, tx, id, caller.UserId, payloads, externalIds, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        await TouchTableAsync(connection, id, caller.UserId, cancellationToken);
        return new DataTableImportResultDto(payloads.Count, skipped, mode);
    }

    /// <summary>Source rows keyed by source field name (file header or record field such as "BillAddr.City").</summary>
    private sealed record SourceRecords(
        IReadOnlyList<string> Fields,
        IReadOnlyList<(string? ExternalId, IReadOnlyDictionary<string, string?> Values)> Rows);

    private async Task<SourceRecords> ReadSourceAsync(DataTableSourceDto source, CancellationToken cancellationToken)
    {
        // A Google Sheet with no connection: read it through its "anyone with the link" share.
        if (source.Type == DataTableSourceTypes.GoogleSheets && source.ConnectorId is null)
        {
            if (string.IsNullOrWhiteSpace(source.FilePath))
                throw new ArgumentException("Paste the link of the Google Sheet.");
            var (content, fileName) = await GoogleSheetsLinkReader.ReadAsync(_httpClientFactory, source.FilePath, cancellationToken);
            await using var _ = content;
            return ReadFile(content, fileName, null);
        }

        if (source.ConnectorId is not { } connectorId)
            throw new ArgumentException("Choose a connection.");

        if (DataTableSourceTypes.IsFile(source.Type))
        {
            if (string.IsNullOrWhiteSpace(source.FilePath))
                throw new ArgumentException(source.Type == DataTableSourceTypes.GoogleSheets
                    ? "Paste the link of the Google Sheet."
                    : "Choose an Excel or CSV file.");
            var (content, _, fileName) = await _connectors.DownloadFileAsync(connectorId, source.FilePath, cancellationToken);
            await using var _ = content;
            var name = string.IsNullOrWhiteSpace(fileName) ? source.FilePath : fileName;
            return ReadFile(content, name, source.SheetName);
        }

        if (source.Type == DataTableSourceTypes.QuickBooks)
        {
            var entity = source.Entity ?? "Customer";
            List<(string? Id, Dictionary<string, string?> Fields)> records;
            if (entity is "Customer" or "Vendor" or "Item")
            {
                var result = await _connectors.ListQuickBooksMastersAsync(connectorId, entity, QuickBooksMaxResults, cancellationToken);
                records = result.Items
                    .Select(i => ((string?)i.Id, FlattenJson(i.RawJson, new Dictionary<string, string?>
                    {
                        ["Id"] = i.Id,
                        ["DisplayName"] = i.DisplayName,
                        ["Email"] = i.Email,
                        ["Active"] = i.Active ? "true" : "false",
                    })))
                    .ToList();
            }
            else
            {
                var result = await _connectors.ListQuickBooksDocumentsAsync(connectorId, entity, QuickBooksMaxResults, cancellationToken);
                records = result.Items
                    .Select(i => ((string?)i.Id, FlattenJson(i.RawJson, new Dictionary<string, string?>
                    {
                        ["Id"] = i.Id,
                        ["DocNumber"] = i.DocNumber,
                        ["TxnDate"] = i.TxnDate,
                        ["TotalAmt"] = i.TotalAmount?.ToString(CultureInfo.InvariantCulture),
                        ["PartyName"] = i.CustomerVendorName,
                        ["Status"] = i.Status,
                    })))
                    .ToList();
            }

            return ToRecords(records);
        }

        if (source.Type == DataTableSourceTypes.SapXsuaa)
        {
            var result = await _connectors.SampleSapPurchaseOrdersAsync(
                connectorId, new ConnectorSapPoSampleRequest(Top: SapMaxResults), cancellationToken);
            var records = result.Items
                .Select(po => ((string?)po.PoNumber, FlattenJson(po.RawJson, new Dictionary<string, string?>
                {
                    ["PoNumber"] = po.PoNumber,
                    ["Vendor"] = po.Vendor,
                    ["VendorName"] = po.VendorName,
                    ["PoDate"] = po.PoDate,
                    ["PoAmount"] = po.PoAmount?.ToString(CultureInfo.InvariantCulture),
                    ["Currency"] = po.Currency,
                    ["CompanyCode"] = po.CompanyCode,
                    ["PurchasingOrganization"] = po.PurchasingOrganization,
                    ["Status"] = po.Status,
                })))
                .ToList();
            return ToRecords(records);
        }

        throw new ArgumentException("Tables can't read from this connection yet.");
    }

    /// <summary>An .xlsx or .csv file: first row is the field names.</summary>
    private static SourceRecords ReadFile(Stream content, string fileName, string? sheetName)
    {
        var sheet = TabularFileReader.Read(content, fileName, string.IsNullOrWhiteSpace(sheetName) ? null : sheetName.Trim());
        var headers = UniqueNames(sheet.Headers);
        var rows = sheet.Rows
            .Select(r => ((string?)null, (IReadOnlyDictionary<string, string?>)headers
                .Select((h, i) => (h, v: r[i]))
                .ToDictionary(x => x.h, x => x.v, StringComparer.Ordinal)))
            .ToList();
        return new SourceRecords(headers, rows);
    }

    private static SourceRecords ToRecords(List<(string? Id, Dictionary<string, string?> Fields)> records)
    {
        var fields = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var record in records)
        foreach (var key in record.Fields.Keys)
            if (seen.Add(key))
                fields.Add(key);
        return new SourceRecords(
            fields,
            records.Select(r => (r.Id, (IReadOnlyDictionary<string, string?>)r.Fields)).ToList());
    }

    private async Task SyncInternalAsync(
        NpgsqlConnection connection, Guid tenantId, Guid id, Guid userId, CancellationToken cancellationToken, bool throwOnError = true)
    {
        var (columns, source) = await LoadSyncInfoAsync(connection, tenantId, id, cancellationToken);
        SourceRecords data;
        try
        {
            data = await ReadSourceAsync(source, cancellationToken);
        }
        catch (Exception ex) when (ex is InvalidOperationException or ArgumentException or NotSupportedException or HttpRequestException)
        {
            await SetSyncErrorAsync(connection, id, ex.Message, cancellationToken);
            if (throwOnError)
                throw new ArgumentException($"Sync failed: {ex.Message}", ex);
            return;
        }

        // A table saved without columns takes every source field as a column.
        var keep = columns.Count > 0
            ? columns
            : AutoColumns(data);

        // Older columns have no SourceField: match them to the field whose key they were made from.
        var bySlug = data.Fields.GroupBy(Slug).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        keep = keep
            .Select(c => c.SourceField is null && bySlug.TryGetValue(c.Key, out var f) ? c with { SourceField = f } : c)
            .ToList();

        var payloads = data.Rows
            .Select(r => JsonSerializer.Serialize(
                keep.ToDictionary(
                    c => c.Key,
                    c => ToTyped(c, c.SourceField is null ? null : r.Values.GetValueOrDefault(c.SourceField))),
                JsonOptions))
            .ToList();
        var externalIds = data.Rows.Select(r => r.ExternalId).ToList();

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        if (source.SyncMode == DataTableSyncModes.New)
        {
            await MergeRowsAsync(connection, tx, id, userId, payloads, externalIds, cancellationToken);
        }
        else
        {
            // Replace only the rows that came from the source; rows people added stay.
            await using (var del = new NpgsqlCommand(
                "DELETE FROM workflow.data_table_rows WHERE table_id = @TableId AND source_data IS NOT NULL;", connection, tx))
            {
                del.Parameters.AddWithValue("@TableId", id);
                await del.ExecuteNonQueryAsync(cancellationToken);
            }

            await InsertRowsAsync(connection, tx, id, userId, payloads, externalIds, cancellationToken, fromSource: true);
        }

        const string updateSql = """
            UPDATE workflow.data_tables
            SET row_count = (SELECT COUNT(*) FROM workflow.data_table_rows WHERE table_id = @TableId), last_synced_at_utc = now(), last_sync_error = NULL,
                columns_json = @Columns, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @TableId;
            """;
        await using (var upd = new NpgsqlCommand(updateSql, connection, tx))
        {
            upd.Parameters.AddWithValue("@TableId", id);
            upd.Parameters.AddWithValue("@UserId", userId);
            upd.Parameters.AddWithValue("@Columns", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(keep, JsonOptions));
            await upd.ExecuteNonQueryAsync(cancellationToken);
        }

        await tx.CommitAsync(cancellationToken);
        await RegisterWebhookAccountAsync(tenantId, source, cancellationToken);
    }

    /// <summary>
    /// NEW sync mode: adds records the table doesn't have yet and updates a row only when its record
    /// changed in the source (matched on the record's id), so edits made here stay until then. Rows people
    /// added are never touched. Records without an id are added only when no source row holds the same values.
    /// </summary>
    private static async Task MergeRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds, CancellationToken cancellationToken)
    {
        if (payloads.Count == 0)
            return;
        const string mergeSql = """
            WITH src AS (
                SELECT DISTINCT ON (COALESCE(x.ext, x.payload)) x.payload::jsonb AS data, x.ext
                FROM unnest(@Payloads, @ExternalIds) AS x(payload, ext)
            ),
            upd AS (
                UPDATE workflow.data_table_rows r
                SET data = src.data, source_data = src.data, modified_by = @UserId, modified_at_utc = now()
                FROM src
                WHERE r.table_id = @TableId AND src.ext IS NOT NULL AND r.external_id = src.ext
                  AND r.source_data IS DISTINCT FROM src.data
                RETURNING r.id
            )
            INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, source_data, created_by, created_at_utc, modified_by, modified_at_utc)
            SELECT gen_random_uuid(), @TableId, src.ext, src.data, src.data, @UserId, now(), @UserId, now()
            FROM src
            WHERE NOT EXISTS (
                SELECT 1 FROM workflow.data_table_rows r
                WHERE r.table_id = @TableId
                  AND ((src.ext IS NOT NULL AND r.external_id = src.ext)
                    OR (src.ext IS NULL AND r.source_data = src.data)));
            """;
        await using var cmd = new NpgsqlCommand(mergeSql, connection, tx) { CommandTimeout = 300 };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.AddWithValue("@Payloads", NpgsqlDbType.Array | NpgsqlDbType.Text, payloads.ToArray());
        cmd.Parameters.AddWithValue("@ExternalIds", NpgsqlDbType.Array | NpgsqlDbType.Text, externalIds.Select(e => (object?)e ?? DBNull.Value).ToArray());
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static List<DataTableColumnDto> AutoColumns(SourceRecords data)
    {
        var keys = UniqueKeys(data.Fields);
        return data.Fields
            .Select((f, i) => new DataTableColumnDto(
                keys[i],
                Humanize(f),
                TabularFileReader.GuessType(data.Rows.Select(r => r.Values.GetValueOrDefault(f))),
                false,
                f))
            .ToList();
    }

    private static async Task InsertRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds, CancellationToken cancellationToken,
        bool fromSource = false)
    {
        if (payloads.Count == 0)
            return;
        // Synced rows also keep their source values, so later syncs can tell them from rows people added.
        var insertSql = $"""
            INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, source_data, created_by, created_at_utc, modified_by, modified_at_utc)
            SELECT gen_random_uuid(), @TableId, x.ext, x.payload::jsonb, {(fromSource ? "x.payload::jsonb" : "NULL")}, @UserId, now(), @UserId, now()
            FROM unnest(@Payloads, @ExternalIds) AS x(payload, ext);
            """;
        await using var ins = new NpgsqlCommand(insertSql, connection, tx) { CommandTimeout = 300 };
        ins.Parameters.AddWithValue("@TableId", tableId);
        ins.Parameters.AddWithValue("@UserId", userId);
        ins.Parameters.AddWithValue("@Payloads", NpgsqlDbType.Array | NpgsqlDbType.Text, payloads.ToArray());
        ins.Parameters.AddWithValue("@ExternalIds", NpgsqlDbType.Array | NpgsqlDbType.Text, externalIds.Select(e => (object?)e ?? DBNull.Value).ToArray());
        await ins.ExecuteNonQueryAsync(cancellationToken);
    }

    private static bool IsSyncDue(DataTableDto table) =>
        DataTableSourceTypes.IsSynced(table.Source.Type)
        && table.Source.SyncIntervalMinutes > 0
        && (table.LastSyncedAtUtc is null
            || table.LastSyncedAtUtc.Value.AddMinutes(table.Source.SyncIntervalMinutes) < DateTime.UtcNow);

    // ── Access ────────────────────────────────────────────────────────────────

    private static DataTablePermissionsDto Resolve(
        DataTableCaller caller, Guid? createdBy, string sourceType, IReadOnlyList<DataTableAccessDto> access, HashSet<Guid> groupIds)
    {
        if (caller.IsAdmin || (createdBy is { } c && c == caller.UserId))
            return Full;

        var matches = access.Where(a =>
            (a.PrincipalType == DataTablePrincipalTypes.User && a.PrincipalId == caller.UserId)
            || (a.PrincipalType == DataTablePrincipalTypes.Group && groupIds.Contains(a.PrincipalId))).ToList();
        if (matches.Count == 0)
            return None;

        var add = matches.Any(a => a.CanAdd);
        var edit = matches.Any(a => a.CanEdit);
        var delete = matches.Any(a => a.CanDelete);
        var view = matches.Any(a => a.CanView || a.CanAdd || a.CanEdit || a.CanDelete);
        return new DataTablePermissionsDto(view, add, edit, delete, false);
    }

    private static async Task SaveAccessAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, IReadOnlyList<DataTableAccessDto> access, CancellationToken cancellationToken)
    {
        await using (var del = new NpgsqlCommand("DELETE FROM workflow.data_table_access WHERE table_id = @TableId;", connection, tx))
        {
            del.Parameters.AddWithValue("@TableId", tableId);
            await del.ExecuteNonQueryAsync(cancellationToken);
        }

        const string sql = """
            INSERT INTO workflow.data_table_access (table_id, principal_type, principal_id, can_view, can_add, can_edit, can_delete)
            VALUES (@TableId, @Type, @PrincipalId, @View, @Add, @Edit, @Delete)
            ON CONFLICT (table_id, principal_type, principal_id) DO UPDATE
            SET can_view = EXCLUDED.can_view, can_add = EXCLUDED.can_add, can_edit = EXCLUDED.can_edit, can_delete = EXCLUDED.can_delete;
            """;
        foreach (var a in access)
        {
            var type = string.Equals(a.PrincipalType, DataTablePrincipalTypes.Group, StringComparison.OrdinalIgnoreCase)
                ? DataTablePrincipalTypes.Group
                : DataTablePrincipalTypes.User;
            if (a.PrincipalId == Guid.Empty)
                continue;
            await using var cmd = new NpgsqlCommand(sql, connection, tx);
            cmd.Parameters.AddWithValue("@TableId", tableId);
            cmd.Parameters.AddWithValue("@Type", type);
            cmd.Parameters.AddWithValue("@PrincipalId", a.PrincipalId);
            cmd.Parameters.AddWithValue("@View", a.CanView || a.CanAdd || a.CanEdit || a.CanDelete);
            cmd.Parameters.AddWithValue("@Add", a.CanAdd);
            cmd.Parameters.AddWithValue("@Edit", a.CanEdit);
            cmd.Parameters.AddWithValue("@Delete", a.CanDelete);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    private static async Task<Dictionary<Guid, List<DataTableAccessDto>>> LoadAllAccessAsync(
        NpgsqlConnection connection, Guid tenantId, CancellationToken cancellationToken, Guid? tableId = null)
    {
        var sql = """
            SELECT a.table_id, a.principal_type, a.principal_id, a.can_view, a.can_add, a.can_edit, a.can_delete,
                   CASE WHEN a.principal_type = 'GROUP' THEN g."Name"
                        ELSE COALESCE(NULLIF(u."DisplayName", ''), u."Email") END
            FROM workflow.data_table_access a
            JOIN workflow.data_tables t ON t.id = a.table_id
            LEFT JOIN users."Users" u ON a.principal_type = 'USER' AND u."Id" = a.principal_id
            LEFT JOIN users."Groups" g ON a.principal_type = 'GROUP' AND g."Id" = a.principal_id
            WHERE t.tenant_id = @TenantId AND t.is_deleted = false
            """ + (tableId is null ? ";" : " AND a.table_id = @TableId;");
        var result = new Dictionary<Guid, List<DataTableAccessDto>>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        if (tableId is not null) cmd.Parameters.AddWithValue("@TableId", tableId.Value);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var id = reader.GetGuid(0);
            if (!result.TryGetValue(id, out var list))
                result[id] = list = [];
            list.Add(new DataTableAccessDto(
                reader.GetString(1),
                reader.GetGuid(2),
                reader.IsDBNull(7) ? null : reader.GetString(7),
                reader.GetBoolean(3),
                reader.GetBoolean(4),
                reader.GetBoolean(5),
                reader.GetBoolean(6)));
        }

        return result;
    }

    private static async Task<HashSet<Guid>> LoadUserGroupIdsAsync(
        NpgsqlConnection connection, Guid userId, CancellationToken cancellationToken)
    {
        var ids = new HashSet<Guid>();
        try
        {
            await using var cmd = new NpgsqlCommand("""SELECT "GroupId" FROM users."UserGroups" WHERE "UserId" = @UserId;""", connection);
            cmd.Parameters.AddWithValue("@UserId", userId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                ids.Add(reader.GetGuid(0));
        }
        catch (PostgresException)
        {
            // UserGroups may not exist on every tenant database.
        }

        return ids;
    }

    // ── Loading ───────────────────────────────────────────────────────────────

    private async Task<DataTableDto?> LoadAsync(
        NpgsqlConnection connection, Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT t.name, t.description, t.columns_json::text, t.source_type, t.source_config_json::text,
                   t.sync_interval_minutes, t.row_count, t.last_synced_at_utc, t.last_sync_error,
                   t.created_at_utc, t.created_by, COALESCE(NULLIF(c."DisplayName", ''), c."Email"),
                   t.modified_at_utc, COALESCE(NULLIF(m."DisplayName", ''), m."Email")
            FROM workflow.data_tables t
            LEFT JOIN users."Users" c ON c."Id" = t.created_by
            LEFT JOIN users."Users" m ON m."Id" = t.modified_by
            WHERE t.id = @Id AND t.tenant_id = @TenantId AND t.is_deleted = false;
            """;
        string name, sourceType, columnsJson;
        string? description, sourceConfigJson, lastSyncError, createdByName, modifiedByName;
        int syncInterval, rowCount;
        DateTime? lastSynced;
        DateTime createdAt, modifiedAt;
        Guid? createdBy;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            name = reader.GetString(0);
            description = reader.IsDBNull(1) ? null : reader.GetString(1);
            columnsJson = reader.GetString(2);
            sourceType = reader.GetString(3);
            sourceConfigJson = reader.IsDBNull(4) ? null : reader.GetString(4);
            syncInterval = reader.GetInt32(5);
            rowCount = reader.GetInt32(6);
            lastSynced = reader.IsDBNull(7) ? null : reader.GetDateTime(7);
            lastSyncError = reader.IsDBNull(8) ? null : reader.GetString(8);
            createdAt = reader.GetDateTime(9);
            createdBy = reader.IsDBNull(10) ? null : reader.GetGuid(10);
            createdByName = reader.IsDBNull(11) ? null : reader.GetString(11);
            modifiedAt = reader.GetDateTime(12);
            modifiedByName = reader.IsDBNull(13) ? null : reader.GetString(13);
        }

        var access = (await LoadAllAccessAsync(connection, tenantId, cancellationToken, id)).GetValueOrDefault(id) ?? [];
        var groupIds = await LoadUserGroupIdsAsync(connection, caller.UserId, cancellationToken);
        var permissions = Resolve(caller, createdBy, sourceType, access, groupIds);
        var columns = JsonSerializer.Deserialize<List<DataTableColumnDto>>(columnsJson, JsonOptions) ?? [];
        var source = ParseSource(sourceType, sourceConfigJson, syncInterval);

        return new DataTableDto(
            id, name, description, columns, source,
            // Only managers see who else has access.
            permissions.CanManage ? access : [],
            rowCount, lastSynced, lastSyncError, createdAt, createdBy, createdByName, modifiedAt, modifiedByName, permissions);
    }

    private static async Task<(IReadOnlyList<DataTableColumnDto> Columns, DataTableSourceDto Source)> LoadSyncInfoAsync(
        NpgsqlConnection connection, Guid tenantId, Guid id, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT columns_json::text, source_type, source_config_json::text, sync_interval_minutes
            FROM workflow.data_tables WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            throw new ArgumentException("Table not found.");
        var columns = JsonSerializer.Deserialize<List<DataTableColumnDto>>(reader.GetString(0), JsonOptions) ?? [];
        return (columns, ParseSource(reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2), reader.GetInt32(3)));
    }

    private sealed record SourceConfig(Guid? ConnectorId, string? FilePath, string? SheetName, string? Entity, string? SyncMode = null);

    private static DataTableSourceDto ParseSource(string type, string? json, int interval)
    {
        var config = string.IsNullOrWhiteSpace(json) ? null : JsonSerializer.Deserialize<SourceConfig>(json, JsonOptions);
        return new DataTableSourceDto(type, config?.ConnectorId, config?.FilePath, config?.SheetName, config?.Entity, interval,
            config?.SyncMode == DataTableSyncModes.New ? DataTableSyncModes.New : DataTableSyncModes.Replace);
    }

    // ── Validation and values ─────────────────────────────────────────────────

    private static (List<DataTableColumnDto> Columns, DataTableSourceDto Source) Validate(DataTableUpsertDto request)
    {
        if (string.IsNullOrWhiteSpace(request.Name))
            throw new ArgumentException("Table name is required.");
        if (request.Name.Trim().Length > 200)
            throw new ArgumentException("Table name must be 200 characters or fewer.");

        var source = NormalizeSource(request.Source);
        var columns = new List<DataTableColumnDto>();
        var usedKeys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var c in request.Columns ?? [])
        {
            var label = c.Label?.Trim();
            if (string.IsNullOrEmpty(label))
                throw new ArgumentException("Every column needs a name.");
            var key = string.IsNullOrWhiteSpace(c.Key) ? Slug(label) : c.Key.Trim();
            var unique = key;
            for (var n = 2; !usedKeys.Add(unique); n++)
                unique = $"{key}_{n}";
            var type = DataTableColumnTypes.All.Contains(c.Type?.ToUpperInvariant()) ? c.Type!.ToUpperInvariant() : "TEXT";
            columns.Add(new DataTableColumnDto(
                unique, label, type, c.Required, NullIfEmpty(c.SourceField),
                type == "TABLE" ? NormalizeInnerColumns(label, c.Columns) : null));
        }

        if (columns.Count == 0 && DataTableSourceTypes.IsByHand(source.Type))
            throw new ArgumentException("Add at least one column.");
        if (source.Type == DataTableSourceTypes.Sla && SlaDataTable.MissingColumns(columns) is { Count: > 0 } missing)
            throw new ArgumentException($"An SLA table needs these columns: {string.Join(", ", missing)}.");

        return (columns, source);
    }

    /// <summary>A TABLE column's inner columns: named, unique keys, and never a TABLE themselves.</summary>
    private static List<DataTableColumnDto>? NormalizeInnerColumns(string parent, IReadOnlyList<DataTableColumnDto>? inner)
    {
        if (inner is null || inner.Count == 0)
            return null;
        var result = new List<DataTableColumnDto>();
        var used = new HashSet<string>(StringComparer.Ordinal);
        foreach (var c in inner.Take(100))
        {
            var label = c.Label?.Trim();
            if (string.IsNullOrEmpty(label))
                throw new ArgumentException($"Every column in {parent} needs a name.");
            var key = string.IsNullOrWhiteSpace(c.Key) ? Slug(label) : c.Key.Trim();
            var unique = key;
            for (var n = 2; !used.Add(unique); n++)
                unique = $"{key}_{n}";
            var type = c.Type?.ToUpperInvariant() is { } t && t != "TABLE" && DataTableColumnTypes.All.Contains(t) ? t : "TEXT";
            result.Add(new DataTableColumnDto(unique, label, type, false, NullIfEmpty(c.SourceField)));
        }

        return result;
    }

    private static DataTableSourceDto NormalizeSource(DataTableSourceDto? source)
    {
        var type = (source?.Type ?? DataTableSourceTypes.Manual).Trim().ToUpperInvariant();
        if (!DataTableSourceTypes.Supported.Contains(type))
            throw new ArgumentException("Tables can't read from this connection yet.");
        if (DataTableSourceTypes.IsByHand(type))
            return new DataTableSourceDto(type, null, null, null, null, 0, DataTableSyncModes.Replace);
        // A Google Sheet shared by link needs no connection.
        var connectorId = source!.ConnectorId == Guid.Empty ? null : source.ConnectorId;
        if (connectorId is null && type != DataTableSourceTypes.GoogleSheets)
            throw new ArgumentException("Choose a connection for the table's source.");

        var isFile = DataTableSourceTypes.IsFile(type);
        if (isFile && string.IsNullOrWhiteSpace(source.FilePath))
            throw new ArgumentException(type == DataTableSourceTypes.GoogleSheets
                ? "Paste the link of the Google Sheet to read from."
                : "Choose the Excel or CSV file to read from.");

        string? entity = null;
        if (!isFile)
        {
            var entities = DataTableProviders.EntitiesOf(type);
            entity = entities.FirstOrDefault(e => string.Equals(e.Id, source.Entity?.Trim(), StringComparison.OrdinalIgnoreCase))?.Id
                ?? entities.FirstOrDefault()?.Id;
        }

        var newRecords = string.Equals(source.SyncMode?.Trim(), DataTableSyncModes.New, StringComparison.OrdinalIgnoreCase);
        return new DataTableSourceDto(
            type,
            connectorId,
            isFile ? source.FilePath?.Trim() : null,
            isFile ? NullIfEmpty(source.SheetName) : null,
            entity,
            newRecords ? DataTableSyncModes.NewRecordsCheckMinutes : Math.Clamp(source.SyncIntervalMinutes, 0, 60 * 24 * 7),
            newRecords ? DataTableSyncModes.New : DataTableSyncModes.Replace);
    }

    private static Dictionary<string, object?> NormalizeRow(IReadOnlyList<DataTableColumnDto> columns, IReadOnlyDictionary<string, object?> values)
    {
        var row = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (var column in columns)
        {
            values.TryGetValue(column.Key, out var raw);
            var text = raw switch
            {
                null => null,
                JsonElement { ValueKind: JsonValueKind.Null or JsonValueKind.Undefined } => null,
                JsonElement { ValueKind: JsonValueKind.String } je => je.GetString(),
                JsonElement je => je.GetRawText(),
                bool b => b ? "true" : "false",
                IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
                _ => raw.ToString(),
            };
            text = string.IsNullOrWhiteSpace(text) ? null : text.Trim();

            if (text is null)
            {
                if (column.Required)
                    throw new ArgumentException($"{column.Label} is required.");
                row[column.Key] = null;
                continue;
            }

            row[column.Key] = column.Type switch
            {
                "NUMBER" => decimal.TryParse(text, NumberStyles.Any, CultureInfo.InvariantCulture, out var d)
                    ? d
                    : throw new ArgumentException($"{column.Label} must be a number."),
                "CURRENCY" => decimal.TryParse(text, NumberStyles.Any, CultureInfo.InvariantCulture, out var amount)
                    ? amount
                    : throw new ArgumentException($"{column.Label} must be an amount."),
                "DATETIME" => DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var at)
                    ? at.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture)
                    : throw new ArgumentException($"{column.Label} must be a date and time."),
                "URL" => Uri.TryCreate(text.Contains("://") ? text : $"https://{text}", UriKind.Absolute, out var uri)
                        && uri.Scheme is "http" or "https"
                    ? uri.ToString()
                    : throw new ArgumentException($"{column.Label} must be a web address."),
                "PHONE" => PhoneChars().IsMatch(text) && text.Count(char.IsDigit) >= 5
                    ? text
                    : throw new ArgumentException($"{column.Label} must be a phone number."),
                "TABLE" => ParseTable(text) ?? throw new ArgumentException($"{column.Label} must be a list of rows."),
                "LONG_TEXT" => text.Length > 20000 ? text[..20000] : text,
                "BOOLEAN" => text.Equals("true", StringComparison.OrdinalIgnoreCase) || text == "1" || text.Equals("yes", StringComparison.OrdinalIgnoreCase),
                "EMAIL" => text.Contains('@') ? text : throw new ArgumentException($"{column.Label} must be an email address."),
                "DATE" => DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var dt)
                    ? dt.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                    : throw new ArgumentException($"{column.Label} must be a date."),
                _ => text.Length > 4000 ? text[..4000] : text,
            };
        }

        return row;
    }

    /// <summary>A source value for a column; a TABLE keeps only its inner columns when it has some.</summary>
    private static object? ToTyped(DataTableColumnDto column, string? value)
    {
        if (column.Type != "TABLE" || column.Columns is not { Count: > 0 } inner)
            return ToTyped(column.Type, value);
        var rows = ParseTable(value);
        return rows?
            .Select(r => inner.ToDictionary(
                c => c.Key,
                c => ToTyped(c.Type, c.SourceField is null ? null : r.GetValueOrDefault(c.SourceField)),
                StringComparer.Ordinal))
            .Where(r => r.Values.Any(v => v is not null))
            .ToList();
    }

    private static object? ToTyped(string type, string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        return type switch
        {
            "NUMBER" when decimal.TryParse(value, NumberStyles.Any, CultureInfo.InvariantCulture, out var d) => d,
            "CURRENCY" when decimal.TryParse(value, NumberStyles.Any, CultureInfo.InvariantCulture, out var amount) => amount,
            "BOOLEAN" => value.Equals("true", StringComparison.OrdinalIgnoreCase),
            "TABLE" => ParseTable(value),
            _ => value,
        };
    }

    [GeneratedRegex(@"^[0-9+()\-.\s/x]+$")]
    private static partial Regex PhoneChars();

    /// <summary>
    /// A TABLE value: a JSON array of rows, each row an object of field → text. Nested objects become
    /// "Parent.Child" fields; nested lists are left out. Null when the text is not a JSON array.
    /// </summary>
    private static List<Dictionary<string, string?>>? ParseTable(string? text)
    {
        if (string.IsNullOrWhiteSpace(text) || !text.TrimStart().StartsWith('['))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(text);
            if (doc.RootElement.ValueKind != JsonValueKind.Array)
                return null;
            var rows = new List<Dictionary<string, string?>>();
            foreach (var item in doc.RootElement.EnumerateArray().Take(1000))
            {
                var row = new Dictionary<string, string?>(StringComparer.Ordinal);
                if (item.ValueKind == JsonValueKind.Object)
                    FlattenInto(row, item, null, 0);
                else if (item.ValueKind != JsonValueKind.Null)
                    row["Value"] = item.ValueKind == JsonValueKind.String ? item.GetString() : item.GetRawText();
                if (row.Count > 0)
                    rows.Add(row);
            }

            return rows;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static void FlattenInto(Dictionary<string, string?> into, JsonElement obj, string? prefix, int depth)
    {
        foreach (var p in obj.EnumerateObject())
        {
            var name = prefix is null ? p.Name : $"{prefix}.{p.Name}";
            switch (p.Value.ValueKind)
            {
                case JsonValueKind.Object when depth < 3:
                    FlattenInto(into, p.Value, name, depth + 1);
                    break;
                case JsonValueKind.String:
                    into[name] = p.Value.GetString();
                    break;
                case JsonValueKind.Number:
                    into[name] = p.Value.GetRawText();
                    break;
                case JsonValueKind.True or JsonValueKind.False:
                    into[name] = p.Value.ValueKind == JsonValueKind.True ? "true" : "false";
                    break;
            }
        }
    }

    private static Dictionary<string, object?> ParseValues(string json)
    {
        var result = new Dictionary<string, object?>(StringComparer.Ordinal);
        using var doc = JsonDocument.Parse(json);
        foreach (var p in doc.RootElement.EnumerateObject())
        {
            result[p.Name] = p.Value.ValueKind switch
            {
                JsonValueKind.Null => null,
                JsonValueKind.String => p.Value.GetString(),
                JsonValueKind.Number => p.Value.GetDecimal(),
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.Array or JsonValueKind.Object => p.Value.Clone(),
                _ => p.Value.GetRawText(),
            };
        }

        return result;
    }

    /// <summary>
    /// Top-level scalars, plus one level of nested objects as "Parent.Child" (e.g. BillAddr.City, VendorRef.name).
    /// Uses <paramref name="fallback"/> when the record has no raw JSON.
    /// </summary>
    private static Dictionary<string, string?> FlattenJson(string? rawJson, Dictionary<string, string?> fallback)
    {
        var fields = new Dictionary<string, string?>(StringComparer.Ordinal);
        if (!string.IsNullOrWhiteSpace(rawJson))
        {
            try
            {
                using var doc = JsonDocument.Parse(rawJson);
                if (doc.RootElement.ValueKind == JsonValueKind.Object)
                {
                    foreach (var p in doc.RootElement.EnumerateObject())
                    {
                        if (p.Name is "domain" or "sparse" or "SyncToken" or "MetaData" or "__metadata")
                            continue;
                        if (p.Value.ValueKind == JsonValueKind.Array)
                        {
                            // Lists of records (e.g. a bill's lines) can fill a TABLE column.
                            if (p.Value.EnumerateArray().Any(e => e.ValueKind == JsonValueKind.Object))
                                fields[p.Name] = p.Value.GetRawText();
                        }
                        else if (p.Value.ValueKind == JsonValueKind.Object)
                        {
                            foreach (var child in p.Value.EnumerateObject())
                            {
                                var scalar = Scalar(child.Value);
                                if (scalar.Ok) fields[$"{p.Name}.{child.Name}"] = scalar.Value;
                            }
                        }
                        else
                        {
                            var scalar = Scalar(p.Value);
                            if (scalar.Ok) fields[p.Name] = scalar.Value;
                        }
                    }
                }
            }
            catch (JsonException)
            {
                // Fall back to the summary fields.
            }
        }

        return fields.Count > 0 ? fields : fallback;

        static (bool Ok, string? Value) Scalar(JsonElement e) => e.ValueKind switch
        {
            JsonValueKind.String => (true, e.GetString()),
            JsonValueKind.Number => (true, e.GetRawText()),
            JsonValueKind.True => (true, "true"),
            JsonValueKind.False => (true, "false"),
            _ => (false, null),
        };
    }

    /// <summary>Duplicate headers become "Name (2)" so each source field has one name.</summary>
    private static List<string> UniqueNames(IReadOnlyList<string> names)
    {
        var used = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<string>(names.Count);
        foreach (var name in names)
        {
            var unique = name;
            for (var n = 2; !used.Add(unique); n++)
                unique = $"{name} ({n})";
            result.Add(unique);
        }

        return result;
    }

    private static List<string> UniqueKeys(IReadOnlyList<string> labels)
    {
        var used = new HashSet<string>(StringComparer.Ordinal);
        var keys = new List<string>(labels.Count);
        foreach (var label in labels)
        {
            var key = Slug(label);
            var unique = key;
            for (var n = 2; !used.Add(unique); n++)
                unique = $"{key}_{n}";
            keys.Add(unique);
        }

        return keys;
    }

    private static string Slug(string label)
    {
        var slug = NonWord().Replace(label.Trim().ToLowerInvariant(), "_").Trim('_');
        if (slug.Length == 0) slug = "column";
        if (char.IsDigit(slug[0])) slug = "c_" + slug;
        return slug.Length > 60 ? slug[..60] : slug;
    }

    private static string Humanize(string name)
    {
        var sb = new StringBuilder(name.Length + 8);
        for (var i = 0; i < name.Length; i++)
        {
            var ch = name[i];
            if (ch == '.') { sb.Append(' '); continue; }
            if (i > 0 && char.IsUpper(ch) && char.IsLower(name[i - 1])) sb.Append(' ');
            sb.Append(ch);
        }

        return sb.ToString();
    }

    [GeneratedRegex("[^a-z0-9]+")]
    private static partial Regex NonWord();

    private static string? NullIfEmpty(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string EscapeLike(string value) =>
        value.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");

    private static void BindTable(NpgsqlCommand cmd, DataTableUpsertDto request, List<DataTableColumnDto> columns, DataTableSourceDto source)
    {
        cmd.Parameters.AddWithValue("@Name", request.Name.Trim());
        cmd.Parameters.AddWithValue("@Description", (object?)NullIfEmpty(request.Description) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Columns", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(columns, JsonOptions));
        cmd.Parameters.AddWithValue("@SourceType", source.Type);
        cmd.Parameters.AddWithValue("@SourceConfig", NpgsqlDbType.Jsonb,
            JsonSerializer.Serialize(new SourceConfig(source.ConnectorId, source.FilePath, source.SheetName, source.Entity, source.SyncMode), JsonOptions));
        cmd.Parameters.AddWithValue("@SyncInterval", source.SyncIntervalMinutes);
    }

    private static async Task TouchTableAsync(NpgsqlConnection connection, Guid id, Guid userId, CancellationToken cancellationToken)
    {
        const string sql = """
            UPDATE workflow.data_tables
            SET row_count = (SELECT COUNT(*) FROM workflow.data_table_rows WHERE table_id = @Id),
                modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@UserId", userId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task SetSyncErrorAsync(NpgsqlConnection connection, Guid id, string error, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            "UPDATE workflow.data_tables SET last_sync_error = @Error WHERE id = @Id;", connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@Error", error.Length > 1000 ? error[..1000] : error);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<int> CountRowsAsync(NpgsqlConnection connection, Guid id, string? search, CancellationToken cancellationToken)
    {
        var sql = "SELECT COUNT(*) FROM workflow.data_table_rows r WHERE r.table_id = @TableId"
            + (search is null ? ";" : " AND r.data::text ILIKE @Search;");
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableId", id);
        if (search is not null) cmd.Parameters.AddWithValue("@Search", search);
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken), CultureInfo.InvariantCulture);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var conn = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(conn))
            throw new InvalidOperationException("Tenant connection is not available.");
        var connection = new NpgsqlConnection(conn);
        await connection.OpenAsync(cancellationToken);
        if (!SchemaEnsured.ContainsKey(conn))
        {
            await using var cmd = new NpgsqlCommand(DataTableSchemaSql.Ensure, connection) { CommandTimeout = 60 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
            SchemaEnsured.TryAdd(conn, true);
        }

        return connection;
    }

    /// <summary>Tenant databases whose data-table schema was already ensured by this process.</summary>
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> SchemaEnsured = new();
}

/// <summary>Same DDL as scripts/postgres/Create_DataTables.sql; idempotent.</summary>
public static class DataTableSchemaSql
{
    public const string Ensure = """
        CREATE SCHEMA IF NOT EXISTS workflow;

        CREATE TABLE IF NOT EXISTS workflow.data_tables (
            id uuid NOT NULL CONSTRAINT pk_data_tables PRIMARY KEY,
            tenant_id uuid NOT NULL,
            name varchar(200) NOT NULL,
            description text NULL,
            columns_json jsonb NOT NULL DEFAULT '[]'::jsonb,
            source_type varchar(32) NOT NULL DEFAULT 'MANUAL',
            source_config_json jsonb NULL,
            sync_interval_minutes integer NOT NULL DEFAULT 0,
            last_synced_at_utc timestamptz NULL,
            last_sync_error text NULL,
            row_count integer NOT NULL DEFAULT 0,
            created_by uuid NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now(),
            modified_by uuid NULL,
            modified_at_utc timestamptz NOT NULL DEFAULT now(),
            is_deleted boolean NOT NULL DEFAULT false
        );
        CREATE INDEX IF NOT EXISTS ix_data_tables_tenant ON workflow.data_tables (tenant_id, is_deleted);

        CREATE TABLE IF NOT EXISTS workflow.data_table_access (
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            principal_type varchar(16) NOT NULL,
            principal_id uuid NOT NULL,
            can_view boolean NOT NULL DEFAULT true,
            can_add boolean NOT NULL DEFAULT false,
            can_edit boolean NOT NULL DEFAULT false,
            can_delete boolean NOT NULL DEFAULT false,
            CONSTRAINT pk_data_table_access PRIMARY KEY (table_id, principal_type, principal_id)
        );

        CREATE TABLE IF NOT EXISTS workflow.data_table_rows (
            id uuid NOT NULL CONSTRAINT pk_data_table_rows PRIMARY KEY,
            table_id uuid NOT NULL REFERENCES workflow.data_tables(id) ON DELETE CASCADE,
            external_id varchar(200) NULL,
            data jsonb NOT NULL DEFAULT '{}'::jsonb,
            created_by uuid NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now(),
            modified_by uuid NULL,
            modified_at_utc timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS ix_data_table_rows_table ON workflow.data_table_rows (table_id, created_at_utc DESC);

        -- source_data: a row's values as last read from the source (NULL for rows people added).
        -- Syncs replace or update only these rows, so rows people add or edit stay.
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'workflow' AND table_name = 'data_table_rows' AND column_name = 'source_data') THEN
                ALTER TABLE workflow.data_table_rows ADD COLUMN source_data jsonb NULL;
                -- Rows already in synced tables all came from their source.
                UPDATE workflow.data_table_rows r SET source_data = r.data
                FROM workflow.data_tables t
                WHERE t.id = r.table_id AND t.source_type <> 'MANUAL';
            END IF;
        END $$;
        """;
}
