using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Workflows.AgentUse;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Tenant data tables (workflow.data_tables / data_table_rows / data_table_access).
/// Access: tenant admin and creator have full rights; everyone else gets what the access list grants,
/// matched by user id or by one of the user's groups. Synced tables (OneDrive, QuickBooks) can also
/// be edited: a sync only replaces or updates the rows that came from the source (source_data set).
/// </summary>
public sealed partial class DataTableService : IDataTableService
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly DataTablePermissionsDto Full = new(true, true, true, true, true);
    private static readonly DataTablePermissionsDto None = new(false, false, false, false, false);

    private readonly ITenantContext _tenantContext;
    private readonly IConnectorOAuthService _connectors;
    private readonly DataTableWebhookRegistry _webhooks;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly DataTableJobRunner _jobs;
    private readonly SaaSApp.SharedKernel.Audit.IRequestVia? _via;
    private readonly SaaSApp.Workflow.Application.Contracts.IWorkflowSlaInsightService? _slaInsight;
    private readonly IAgentUseWorkflowStore? _workflows;
    private readonly IServiceProvider? _services;

    public DataTableService(
        ITenantContext tenantContext,
        IConnectorOAuthService connectors,
        DataTableWebhookRegistry webhooks,
        IHttpClientFactory httpClientFactory,
        DataTableJobRunner jobs,
        SaaSApp.SharedKernel.Audit.IRequestVia? requestVia = null,
        SaaSApp.Workflow.Application.Contracts.IWorkflowSlaInsightService? slaInsight = null,
        IAgentUseWorkflowStore? workflows = null,
        IServiceProvider? services = null)
    {
        _services = services;
        _slaInsight = slaInsight;
        _workflows = workflows;
        _tenantContext = tenantContext;
        _connectors = connectors;
        _webhooks = webhooks;
        _httpClientFactory = httpClientFactory;
        _jobs = jobs;
        _via = requestVia;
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
                   COALESCE(NULLIF(TRIM(CONCAT(m."FirstName", ' ', m."LastName")), ''), NULLIF(m."DisplayName", ''), m."Email"), COALESCE(NULLIF(TRIM(CONCAT(c."FirstName", ' ', c."LastName")), ''), NULLIF(c."DisplayName", ''), c."Email")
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
        // Tables that read from an outside source are set up in the app, where the connection is chosen and checked.
        if (IsMcp && !DataTableSourceTypes.IsByHand(source.Type))
            throw new ArgumentException("Tables that read from an outside source are set up in Settings > Tables. Create a table you fill by hand (source type MANUAL).");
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
        await LogChangeAsync(connection, tx, id, null, "create", caller.UserId, null, null, ViaText, null, null, null,
            $"Created \"{request.Name.Trim()}\" with {columns.Count} columns", cancellationToken);
        await tx.CommitAsync(cancellationToken);
        await EnsureStorageAsync(connection, id, cancellationToken);

        if (DataTableSourceTypes.IsSynced(source.Type))
            await SyncInBackgroundAsync(tenantId, id, caller.UserId, JobWait, cancellationToken);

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
            throw new DataTableForbiddenException("Only an Admin or the table's creator can change this table.");

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await EnsureNewKeysHaveNoRepeatsAsync(connection, tx, id, existing.Columns, columns, cancellationToken);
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
            await SyncInBackgroundAsync(tenantId, id, caller.UserId, JobWait, cancellationToken);

        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }

    public async Task<bool> DeleteAsync(
        Guid tenantId, DataTableCaller caller, Guid id, bool force = false, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var existing = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (existing is null)
            return false;
        if (!existing.Permissions.CanManage)
            throw new DataTableForbiddenException("Only an Admin or the table's creator can delete this table.");
        if (!force)
        {
            var usage = await FindUsageAsync(connection, tenantId, id, cancellationToken);
            if (usage.InUse)
                throw new DataTableInUseException(usage);
        }

        const string sql = """
            UPDATE workflow.data_tables
            SET is_deleted = true, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            if (await cmd.ExecuteNonQueryAsync(cancellationToken) == 0)
                return false;
        }

        await LogChangeAsync(connection, null, id, null, "drop", caller.UserId, null, null, ViaText, null, null, existing.RowCount,
            $"Deleted \"{existing.Name}\" with {existing.RowCount} rows", cancellationToken);
        return true;
    }

    /// <summary>The most rows one page can hold (a download of a whole table asks for this many at a time).</summary>
    private const int MaxPageSize = 5000;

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
            await SyncInBackgroundAsync(tenantId, id, caller.UserId, DueSyncWait, cancellationToken);

        var page = Math.Max(1, query.Page);
        var pageSize = Math.Clamp(query.PageSize, 1, MaxPageSize);
        var offset = (long)(page - 1) * pageSize;
        var search = string.IsNullOrWhiteSpace(query.Search) ? null : $"%{EscapeLike(query.Search.Trim())}%";
        var (filterSql, filterParams) = BuildFilters(table.Columns, query.Filters);
        var filtered = search is not null || filterSql.Length > 0;
        var sortColumn = table.Columns.FirstOrDefault(c => c.Key == query.SortBy);
        var direction = query.SortDesc ? "DESC" : "ASC";
        var orderBy = sortColumn is null
            ? query.SortBy == "__created" ? $"r.row_no {direction}" : "r.row_no DESC"
            : (DataTableColumnTypes.IsNumeric(sortColumn.Type)
                ? $"CASE WHEN (r.data->>@SortKey) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data->>@SortKey)::numeric END {direction} NULLS LAST"
                : $"lower(r.data->>@SortKey) {direction} NULLS LAST") + ", r.row_no";

        // The page's ids first, then its values: rows before the page are never read in full. Counting matches
        // means reading every row, so it is done for a search only; otherwise the table knows its own count.
        var sql = $"""
            WITH page AS MATERIALIZED (
                SELECT r.id, {(filtered ? "COUNT(*) OVER()" : "NULL::bigint")} AS total
                FROM workflow.data_table_rows r
                WHERE r.table_id = @TableId{(search is null ? string.Empty : " AND r.data::text ILIKE @Search")}{filterSql}
                ORDER BY {orderBy}
                LIMIT @Limit OFFSET @Offset
            )
            SELECT r.id, r.data::text, r.modified_at_utc, COALESCE(NULLIF(TRIM(CONCAT(u."FirstName", ' ', u."LastName")), ''), NULLIF(u."DisplayName", ''), u."Email"), page.total,
                   r.modified_agent, r.modified_via
            FROM page
            JOIN workflow.data_table_rows r ON r.table_id = @TableId AND r.id = page.id
            LEFT JOIN users."Users" u ON u."Id" = r.modified_by
            ORDER BY {orderBy};
            """;
        var items = new List<DataTableRowDto>();
        long? found = null;
        await using (var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 120 })
        {
            cmd.Parameters.AddWithValue("@TableId", id);
            if (search is not null) cmd.Parameters.AddWithValue("@Search", search);
            foreach (var (name, value) in filterParams) cmd.Parameters.AddWithValue(name, value);
            if (sortColumn is not null) cmd.Parameters.AddWithValue("@SortKey", sortColumn.Key);
            cmd.Parameters.AddWithValue("@Limit", pageSize);
            cmd.Parameters.AddWithValue("@Offset", offset);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                found = reader.IsDBNull(4) ? null : reader.GetInt64(4);
                items.Add(new DataTableRowDto(
                    reader.GetGuid(0),
                    ParseValues(reader.GetString(1)),
                    reader.GetDateTime(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    ChangedBy(reader.IsDBNull(3) ? null : reader.GetString(3),
                        reader.IsDBNull(5) ? null : reader.GetString(5), reader.IsDBNull(6) ? null : reader.GetString(6))));
            }
        }

        // A page that is not full is the last one, so it tells the count too.
        long total;
        if (found is { } matches)
            total = matches;
        else if (items.Count == 0)
            total = page == 1 ? 0 : await CountRowsAsync(connection, id, search, filterSql, filterParams, cancellationToken);
        else if (items.Count < pageSize)
            total = offset + items.Count;
        else
            total = Math.Max(table.RowCount, offset + items.Count);

        return new DataTableRowPageDto(items, (int)total, page, pageSize);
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
        await EnsureStorageAsync(connection, id, cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        const string sql = """
            INSERT INTO workflow.data_table_rows (id, table_id, data, created_by, created_at_utc, modified_by, modified_at_utc, modified_via)
            VALUES (@Id, @TableId, @Data, @UserId, now(), @UserId, now(), @Via);
            """;
        var newJson = JsonSerializer.Serialize(data, JsonOptions);
        await EnsureKeyIsFreeAsync(connection, tx, id, table.Columns, newJson, null, cancellationToken);
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Id", rowId);
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Data", NpgsqlDbType.Jsonb, newJson);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)ViaText ?? DBNull.Value });
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await LogChangeAsync(connection, tx, id, rowId, "add", caller.UserId, null, null, ViaText, null, newJson, null, null, cancellationToken);

        await TouchTableAsync(connection, id, caller.UserId, 1, cancellationToken, tx);
        await tx.CommitAsync(cancellationToken);
        await RefreshOpenRequestsAsync(connection, id);
        return await SavedRowAsync(connection, rowId, data, caller.UserId, cancellationToken);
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
        var newJson = JsonSerializer.Serialize(data, JsonOptions);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        string? oldJson;
        await using (var read = new NpgsqlCommand(
            "SELECT data::text FROM workflow.data_table_rows WHERE id = @RowId AND table_id = @TableId FOR UPDATE;", connection, tx))
        {
            read.Parameters.AddWithValue("@RowId", rowId);
            read.Parameters.AddWithValue("@TableId", id);
            oldJson = await read.ExecuteScalarAsync(cancellationToken) as string;
        }

        if (oldJson is null)
            return null;
        // Only a changed key can collide with another row.
        var keyColumns = KeyColumns(table.Columns);
        if (keyColumns.Count > 0 && KeyOfJson(keyColumns, oldJson) != KeyOfJson(keyColumns, newJson))
            await EnsureKeyIsFreeAsync(connection, tx, id, table.Columns, newJson, rowId, cancellationToken);
        const string sql = """
            UPDATE workflow.data_table_rows
            SET data = @Data, modified_by = @UserId, modified_agent = NULL, modified_via = @Via, modified_at_utc = now()
            WHERE id = @RowId AND table_id = @TableId;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@RowId", rowId);
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Data", NpgsqlDbType.Jsonb, newJson);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)ViaText ?? DBNull.Value });
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await LogChangeAsync(connection, tx, id, rowId, "update", caller.UserId, null, null, ViaText, oldJson, newJson, null, null, cancellationToken);
        await TouchTableAsync(connection, id, caller.UserId, 0, cancellationToken, tx);
        await tx.CommitAsync(cancellationToken);
        await RefreshOpenRequestsAsync(connection, id);
        return await SavedRowAsync(connection, rowId, data, caller.UserId, cancellationToken);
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

        const string sql = "DELETE FROM workflow.data_table_rows WHERE table_id = @TableId AND id = ANY(@Ids) RETURNING id, data::text;";
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        var removed = new List<(Guid Id, string Data)>();
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.AddWithValue("@Ids", rowIds.ToArray());
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                removed.Add((reader.GetGuid(0), reader.GetString(1)));
        }

        var deleted = removed.Count;
        await LogDeletedRowsAsync(connection, tx, id, caller.UserId, ViaText, removed, cancellationToken);

        await TouchTableAsync(connection, id, caller.UserId, -deleted, cancellationToken, tx);
        await tx.CommitAsync(cancellationToken);
        return true;
    }

    // ── Sync and import ───────────────────────────────────────────────────────

    public async Task<DataTableSourcePreviewDto> PreviewSourceAsync(
        DataTableSourceDto source, CancellationToken cancellationToken = default)
    {
        var normalized = NormalizeSource(source);
        await using var data = await ReadSourceAsync(normalized, cancellationToken);
        // A file is here already, so all its rows are counted; a connection's other records are left for the import.
        return await ToPreviewAsync(data, countAll: DataTableSourceTypes.IsFile(normalized.Type));
    }

    public async Task<DataTableSourcePreviewDto> PreviewFileAsync(
        Stream content, string fileName, string? sheetName, CancellationToken cancellationToken = default)
    {
        // An .xlsx file's sheet names: the first is the main sheet, the others may hold a table column's line items.
        IReadOnlyList<string>? sheets = null;
        if (content.CanSeek && Path.GetExtension(fileName).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                content.Position = 0;
                sheets = TabularFileReader.ListXlsxSheets(content);
            }
            catch (Exception ex) when (IsBadFile(ex))
            {
                // The read below says what is wrong with the file.
            }
            finally
            {
                content.Position = 0;
            }
        }

        await using var data = await ReadFileAsync(content, fileName, sheetName);
        var preview = await ToPreviewAsync(data, countAll: true);
        return sheets is { Count: > 1 } ? preview with { Sheets = sheets } : preview;
    }

    private const int PreviewSampleRows = 5;

    private static async Task<DataTableSourcePreviewDto> ToPreviewAsync(SourceRecords data, bool countAll)
    {
        var fields = data.Fields
            .Select(f =>
            {
                var values = data.Head.Select(r => r.Values.GetValueOrDefault(f)).ToList();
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
        var sampleRows = data.Head.Take(PreviewSampleRows).Select(r => r.Values).ToList();
        if (!countAll)
            return new DataTableSourcePreviewDto(fields, data.Head.Count, sampleRows, MoreRows: data.Head.Count >= SourcePageSize);

        var count = 0;
        try
        {
            await foreach (var _ in data.AllAsync())
                count++;
        }
        catch (Exception ex) when (IsBadFile(ex))
        {
            throw new ArgumentException("The file could not be read. Save it again as Excel (.xlsx) or CSV, then try again.", ex);
        }

        return new DataTableSourcePreviewDto(fields, count, sampleRows);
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

        await RunJobAsync(tenantId, id, caller.UserId, "SYNC", JobWait,
            (service, job, own) => service.SyncInternalAsync(own, tenantId, id, caller.UserId, CancellationToken.None, job: job),
            cancellationToken);
        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }

    private static List<DataTableColumnDto> AutoColumns(SourceRecords data)
    {
        var keys = UniqueKeys(data.Fields);
        return data.Fields
            .Select((f, i) => new DataTableColumnDto(
                keys[i],
                Humanize(f),
                TabularFileReader.GuessType(data.Head.Select(r => r.Values.GetValueOrDefault(f))),
                false,
                f))
            .ToList();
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
                        ELSE COALESCE(NULLIF(TRIM(CONCAT(u."FirstName", ' ', u."LastName")), ''), NULLIF(u."DisplayName", ''), u."Email") END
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

    internal static async Task<HashSet<Guid>> LoadUserGroupIdsAsync(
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
                   t.created_at_utc, t.created_by, COALESCE(NULLIF(TRIM(CONCAT(c."FirstName", ' ', c."LastName")), ''), NULLIF(c."DisplayName", ''), c."Email"),
                   t.modified_at_utc, COALESCE(NULLIF(TRIM(CONCAT(m."FirstName", ' ', m."LastName")), ''), NULLIF(m."DisplayName", ''), m."Email")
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

    // ── Key columns ───────────────────────────────────────────────────────────

    private static List<DataTableColumnDto> KeyColumns(IReadOnlyList<DataTableColumnDto> columns) =>
        columns.Where(c => c.IsKey && c.Type != "TABLE").ToList();

    /// <summary>One key column's value as the database reads it with <c>-&gt;&gt;</c>, trimmed and lower-cased; null when empty.</summary>
    private static string? KeyPart(string? text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.Trim().ToLowerInvariant();

    /// <summary>A row's key: its key column values together; null when any of them is empty.</summary>
    private static string? KeyOfJson(IReadOnlyList<DataTableColumnDto> keys, string json)
    {
        using var doc = JsonDocument.Parse(json);
        var parts = new List<string>(keys.Count);
        foreach (var column in keys)
        {
            if (!doc.RootElement.TryGetProperty(column.Key, out var value))
                return null;
            var text = value.ValueKind switch
            {
                JsonValueKind.String => value.GetString(),
                JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False => value.GetRawText(),
                _ => null,
            };
            var part = KeyPart(text);
            if (part is null)
                return null;
            parts.Add(part);
        }

        return string.Join('\u001f', parts);
    }

    /// <summary>Refuses a row whose key columns repeat those of another row. Waits for a running import of the table first.</summary>
    private static async Task EnsureKeyIsFreeAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, IReadOnlyList<DataTableColumnDto> columns,
        string rowJson, Guid? ignoreRowId, CancellationToken cancellationToken)
    {
        var keys = KeyColumns(columns);
        if (keys.Count == 0 || KeyOfJson(keys, rowJson) is null)
            return;
        await LockWriteAsync(connection, tx, tableId);
        using var doc = JsonDocument.Parse(rowJson);
        var sql = new System.Text.StringBuilder("SELECT 1 FROM workflow.data_table_rows r WHERE r.table_id = @TableId");
        await using var cmd = new NpgsqlCommand { Connection = connection, Transaction = tx };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        for (var i = 0; i < keys.Count; i++)
        {
            var value = doc.RootElement.GetProperty(keys[i].Key);
            var text = value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText();
            sql.Append($" AND lower(btrim(r.data->>@K{i})) = @V{i}");
            cmd.Parameters.AddWithValue($"@K{i}", keys[i].Key);
            cmd.Parameters.AddWithValue($"@V{i}", KeyPart(text)!);
        }

        if (ignoreRowId is { } ignore)
        {
            sql.Append(" AND r.id <> @RowId");
            cmd.Parameters.AddWithValue("@RowId", ignore);
        }

        cmd.CommandText = sql.Append(" LIMIT 1;").ToString();
        if (await cmd.ExecuteScalarAsync(cancellationToken) is not null)
            throw new ArgumentException(
                $"A row with the same {string.Join(" and ", keys.Select(k => k.Label))} already exists.");
    }

    /// <summary>
    /// Refuses turning Unique on (or changing which columns are Unique) while the rows already repeat those values.
    /// Columns that stay as they were are not checked, so a table can still be edited.
    /// </summary>
    private static async Task EnsureNewKeysHaveNoRepeatsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, IReadOnlyList<DataTableColumnDto> before,
        IReadOnlyList<DataTableColumnDto> after, CancellationToken cancellationToken)
    {
        var keys = KeyColumns(after);
        if (keys.Count == 0 || !KeysChanged(before, after))
            return;
        await LockWriteAsync(connection, tx, tableId);
        await using var cmd = new NpgsqlCommand { Connection = connection, Transaction = tx, CommandTimeout = 120 };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        var filled = new List<string>(keys.Count);
        var grouped = new List<string>(keys.Count);
        for (var i = 0; i < keys.Count; i++)
        {
            filled.Add($"btrim(coalesce(r.data->>@K{i}, '')) <> ''");
            grouped.Add($"lower(btrim(r.data->>@K{i}))");
            cmd.Parameters.AddWithValue($"@K{i}", keys[i].Key);
        }

        cmd.CommandText =
            $"SELECT 1 FROM workflow.data_table_rows r WHERE r.table_id = @TableId AND {string.Join(" AND ", filled)} "
            + $"GROUP BY {string.Join(", ", grouped)} HAVING count(*) > 1 LIMIT 1;";
        if (await cmd.ExecuteScalarAsync(cancellationToken) is null)
            return;

        var names = string.Join(" and ", keys.Select(k => k.Label));
        throw new ArgumentException(
            $"{names} already has repeated values in this table. Remove the duplicate rows first, or turn Unique off.");
    }

    internal static bool KeysChanged(IReadOnlyList<DataTableColumnDto> before, IReadOnlyList<DataTableColumnDto> after) =>
        !KeyColumns(before).Select(c => c.Key).ToHashSet(StringComparer.Ordinal)
            .SetEquals(KeyColumns(after).Select(c => c.Key));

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
            var isKey = c.IsKey && type != "TABLE";
            columns.Add(new DataTableColumnDto(
                unique, label, type, c.Required || isKey, NullIfEmpty(c.SourceField),
                type == "TABLE" ? NormalizeInnerColumns(label, c.Columns) : null, isKey));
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

    internal static Dictionary<string, object?> ParseValues(string json)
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

    /// <summary>The table was changed. <paramref name="added"/>: how many more rows it has (fewer when negative), or null to count them.</summary>
    private static async Task TouchTableAsync(
        NpgsqlConnection connection, Guid id, Guid userId, int? added, CancellationToken cancellationToken, NpgsqlTransaction? tx = null)
    {
        var sql = $"""
            UPDATE workflow.data_tables
            SET row_count = {(added is null ? "(SELECT COUNT(*) FROM workflow.data_table_rows WHERE table_id = @Id)" : "GREATEST(0, row_count + @Added)")},
                modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, tx) { CommandTimeout = WriteTimeout };
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@UserId", userId);
        if (added is not null) cmd.Parameters.AddWithValue("@Added", added.Value);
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

    /// <summary>
    /// The extra WHERE conditions for the column filters, with their parameters. Keys are matched against the table's
    /// own columns (an unknown key is ignored) and every value travels as a parameter.
    /// </summary>
    private static (string Sql, List<(string Name, object Value)> Params) BuildFilters(
        IReadOnlyList<DataTableColumnDto> columns, IReadOnlyList<DataTableColumnFilter>? filters)
    {
        var sql = new System.Text.StringBuilder();
        var parameters = new List<(string, object)>();
        var n = 0;
        foreach (var filter in (filters ?? []).Take(30))
        {
            var column = columns.FirstOrDefault(c => c.Key == filter.Key);
            if (column is null || column.Type == "TABLE")
                continue;
            var i = n++;
            var key = $"@FKey{i}";
            var field = $"(r.data->>{key})";
            parameters.Add((key, column.Key));

            if (column.Type == "BOOLEAN")
            {
                if (string.IsNullOrWhiteSpace(filter.Exact)) continue;
                sql.Append($" AND COALESCE({field}, 'false') = @FEq{i}");
                parameters.Add(($"@FEq{i}", filter.Exact.Trim().Equals("true", StringComparison.OrdinalIgnoreCase) ? "true" : "false"));
            }
            else if (DataTableColumnTypes.IsNumeric(column.Type))
            {
                var number = $"(CASE WHEN {field} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN {field}::numeric END)";
                if (decimal.TryParse(filter.From, NumberStyles.Float, CultureInfo.InvariantCulture, out var min))
                {
                    sql.Append($" AND {number} >= @FMin{i}");
                    parameters.Add(($"@FMin{i}", min));
                }
                if (decimal.TryParse(filter.To, NumberStyles.Float, CultureInfo.InvariantCulture, out var max))
                {
                    sql.Append($" AND {number} <= @FMax{i}");
                    parameters.Add(($"@FMax{i}", max));
                }
                if (decimal.TryParse(filter.Exact, NumberStyles.Float, CultureInfo.InvariantCulture, out var exact))
                {
                    sql.Append($" AND {number} = @FNum{i}");
                    parameters.Add(($"@FNum{i}", exact));
                }
            }
            else if (column.Type is "DATE" or "DATETIME")
            {
                // Dates are kept as ISO text, so the first ten characters compare as days.
                var day = $"(CASE WHEN {field} ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}' THEN left({field}, 10) END)";
                if (DateOnly.TryParseExact(filter.From, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from))
                {
                    sql.Append($" AND {day} >= @FFrom{i}");
                    parameters.Add(($"@FFrom{i}", from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)));
                }
                if (DateOnly.TryParseExact(filter.To, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to))
                {
                    sql.Append($" AND {day} <= @FTo{i}");
                    parameters.Add(($"@FTo{i}", to.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)));
                }
            }
            else if (!string.IsNullOrWhiteSpace(filter.Contains))
            {
                sql.Append($" AND {field} ILIKE @FLike{i}");
                parameters.Add(($"@FLike{i}", $"%{EscapeLike(filter.Contains.Trim())}%"));
            }
        }

        return (sql.ToString(), parameters);
    }

    private static async Task<int> CountRowsAsync(
        NpgsqlConnection connection, Guid id, string? search, string filterSql,
        List<(string Name, object Value)> filterParams, CancellationToken cancellationToken)
    {
        var sql = "SELECT COUNT(*) FROM workflow.data_table_rows r WHERE r.table_id = @TableId"
            + (search is null ? string.Empty : " AND r.data::text ILIKE @Search") + filterSql + ";";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableId", id);
        if (search is not null) cmd.Parameters.AddWithValue("@Search", search);
        foreach (var (name, value) in filterParams) cmd.Parameters.AddWithValue(name, value);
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
            await using var cmd = new NpgsqlCommand(DataTableSchemaSql.Ensure, connection) { CommandTimeout = 900 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
            SchemaEnsured.TryAdd(conn, true);
        }

        return connection;
    }

    /// <summary>Tenant databases whose data-table schema was already ensured by this process.</summary>
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> SchemaEnsured = new();
}
