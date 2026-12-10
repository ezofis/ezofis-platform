using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Where Custom Setup's rules are read from: an SLA form's entries, or an SLA table's rows
/// (<see cref="SlaDataTable"/>). A row is handed on shaped like an entry, so the rest of the SLA code
/// does not know the difference.
/// </summary>
public sealed partial class WorkflowSlaTimerService
{
    private async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LoadSlaRowsAsync(
        string slaMasterId, IReadOnlyList<string> entryIds, CancellationToken cancellationToken)
    {
        if (SlaDataTable.TryParse(slaMasterId, out var tableId))
        {
            var ids = entryIds.Select(id => Guid.TryParse(id, out var parsed) ? parsed : (Guid?)null)
                .OfType<Guid>().ToArray();
            return ids.Length == 0 ? [] : await LoadTableRowsAsync(tableId, ids, cancellationToken);
        }

        var found = await _formEntryService.GetEntriesAsync(slaMasterId, string.Join(",", entryIds), cancellationToken);
        return found.Entries?.ToList() ?? [];
    }

    private async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LoadAllSlaRowsAsync(
        string slaMasterId, CancellationToken cancellationToken)
    {
        if (SlaDataTable.TryParse(slaMasterId, out var tableId))
            return await LoadTableRowsAsync(tableId, null, cancellationToken);

        var list = await _formEntryService.ListEntriesAsync(
            slaMasterId, new FormEntryAllRequest(ItemsPerPage: EntryNameLimit), cancellationToken);
        return list.Entries?.ToList() ?? [];
    }

    private async Task<IReadOnlyList<FormFieldLabel>> LoadSlaFieldsAsync(string slaMasterId, CancellationToken cancellationToken)
    {
        if (!SlaDataTable.TryParse(slaMasterId, out var tableId))
            return await _formEntryService.GetFieldLabelsAsync(slaMasterId, cancellationToken);

        await using var connection = await OpenTablesAsync(cancellationToken);
        if (connection == null)
            return [];
        await using var cmd = new NpgsqlCommand(
            """
            SELECT columns_json::text FROM workflow.data_tables
            WHERE id = @TableId AND source_type = @Sla AND is_deleted = false
              AND (@TenantId::uuid IS NULL OR tenant_id = @TenantId);
            """,
            connection);
        AddTableParameters(cmd, tableId);
        return await cmd.ExecuteScalarAsync(cancellationToken) is string json ? TableFields(json) : [];
    }

    private async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> LoadTableRowsAsync(
        Guid tableId, Guid[]? rowIds, CancellationToken cancellationToken)
    {
        await using var connection = await OpenTablesAsync(cancellationToken);
        if (connection == null)
            return [];
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT r.id, r.data::text
            FROM workflow.data_table_rows r
            JOIN workflow.data_tables t ON t.id = r.table_id
            WHERE t.id = @TableId AND t.source_type = @Sla AND t.is_deleted = false
              AND (@TenantId::uuid IS NULL OR t.tenant_id = @TenantId)
              {(rowIds == null ? "" : "AND r.id = ANY(@RowIds)")}
            ORDER BY r.created_at_utc
            LIMIT {EntryNameLimit};
            """,
            connection);
        AddTableParameters(cmd, tableId);
        if (rowIds != null)
            cmd.Parameters.AddWithValue("@RowIds", rowIds);

        var rows = new List<IReadOnlyDictionary<string, object?>>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            rows.Add(TableRow(reader.GetGuid(0), reader.GetString(1)));
        return rows;
    }

    private void AddTableParameters(NpgsqlCommand cmd, Guid tableId)
    {
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.AddWithValue("@Sla", DataTableSourceTypes.Sla);
        cmd.Parameters.Add(new NpgsqlParameter("@TenantId", NpgsqlTypes.NpgsqlDbType.Uuid)
        {
            Value = (object?)_tenantContext.TenantId ?? DBNull.Value
        });
    }

    /// <summary>Null when this tenant has no tables yet (their storage is created the first time Tables is opened).</summary>
    private async Task<NpgsqlConnection?> OpenTablesAsync(CancellationToken cancellationToken)
    {
        var connection = new NpgsqlConnection(_tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved."));
        try
        {
            await connection.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                "SELECT to_regclass('workflow.data_table_rows') IS NOT NULL;", connection);
            if (await cmd.ExecuteScalarAsync(cancellationToken) is true)
                return connection;
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }

        await connection.DisposeAsync();
        return null;
    }

    /// <summary>A table row shaped like a form entry: its id as item_id, then its values by column key.</summary>
    internal static IReadOnlyDictionary<string, object?> TableRow(Guid id, string json)
    {
        var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        using (var doc = JsonDocument.Parse(json))
        {
            foreach (var cell in doc.RootElement.EnumerateObject())
                row[cell.Name] = cell.Value.ValueKind == JsonValueKind.Null ? null : cell.Value.Clone();
        }

        row["item_id"] = id.ToString();
        return row;
    }

    /// <summary>A table's columns, and the columns inside its Table columns, as form fields: key to label.</summary>
    internal static IReadOnlyList<FormFieldLabel> TableFields(string columnsJson)
    {
        var columns = JsonSerializer.Deserialize<List<DataTableColumnDto>>(columnsJson, TableJson) ?? [];
        return columns
            .SelectMany(c => (c.Columns ?? []).Prepend(c))
            .Select(c => new FormFieldLabel(c.Key, c.Label, c.Type, null))
            .ToList();
    }

    private static readonly JsonSerializerOptions TableJson = new(JsonSerializerDefaults.Web);
}
