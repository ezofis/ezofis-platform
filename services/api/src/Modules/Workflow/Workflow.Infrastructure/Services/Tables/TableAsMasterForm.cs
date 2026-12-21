using System.Globalization;
using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// A table of Settings > Tables, read the way a master form is: each column is a field (its key is the field id) and each row an
/// entry. Form fields that save <c>table:{id}</c> as their master form so work on web, portal and mobile.
/// Read only. Columns that hold a list of rows (a PO's lines) are left out: a field cannot show them.
/// </summary>
internal sealed class TableAsMasterForm
{
    private readonly Guid _id;
    private readonly string _name;
    private readonly DateTime _createdAt;
    private readonly DateTime _modifiedAt;
    private readonly List<DataTableColumnDto> _columns;

    private TableAsMasterForm(Guid id, string name, DateTime createdAt, DateTime modifiedAt, List<DataTableColumnDto> columns)
    {
        (_id, _name, _createdAt, _modifiedAt) = (id, name, createdAt, modifiedAt);
        _columns = columns.Where(c => c.Type != "TABLE").ToList();
    }

    private string FormId => SlaDataTable.IdPrefix + _id.ToString("D");

    /// <summary>Null when the tenant has no such table.</summary>
    public static async Task<TableAsMasterForm?> LoadAsync(NpgsqlConnection connection, Guid tenantId, Guid id, CancellationToken ct)
    {
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('workflow.data_tables') IS NOT NULL;", connection))
        {
            if (await exists.ExecuteScalarAsync(ct) is not true)
                return null;
        }

        await using var cmd = new NpgsqlCommand("""
            SELECT name, created_at_utc, modified_at_utc, columns_json::text FROM workflow.data_tables
            WHERE id = @Id AND tenant_id = @Tenant AND NOT is_deleted;
            """, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@Tenant", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct))
            return null;
        return new TableAsMasterForm(id, reader.GetString(0), reader.GetDateTime(1), reader.GetDateTime(2),
            JsonSerializer.Deserialize<List<DataTableColumnDto>>(reader.GetString(3), JsonSerializerOptions.Web) ?? []);
    }

    public IReadOnlyList<FormFieldLabel> Fields =>
        _columns.Select(c => new FormFieldLabel(c.Key, c.Label, FieldType(c.Type), c.Key)).ToList();

    public FormByIdResult Describe() => new(
        FormId, _name, null, "TABLE", null, "PUBLISHED", string.Empty, null, _createdAt, _modifiedAt,
        JsonSerializer.SerializeToElement(new
        {
            panels = new[]
            {
                new { title = _name, fields = _columns.Select(c => new { id = c.Key, label = c.Label, type = FieldType(c.Type) }) },
            },
        }));

    public async Task<FormEntryAllResult> ListAsync(NpgsqlConnection connection, FormEntryAllRequest request, CancellationToken ct)
    {
        if (request.FilterBy is { Count: > 0 })
            throw new InvalidOperationException("Filters are not supported for a table. Read its rows by column instead.");
        var page = Math.Max(1, request.CurrentPage);
        var size = Math.Max(0, request.ItemsPerPage);
        await using var count = new NpgsqlCommand("SELECT count(*) FROM workflow.data_table_rows WHERE table_id = @Table;", connection);
        count.Parameters.AddWithValue("@Table", _id);
        var total = Convert.ToInt32(await count.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
        // As for a form, a page size of 0 is every row.
        var rows = size == 0
            ? await RowsAsync(connection, [], null, 0, ct)
            : await RowsAsync(connection, [], size, (long)(page - 1) * size, ct);
        return new FormEntryAllResult(FormEntryGetStatus.Found, FormId, rows, new FormAllMeta(page, size, total));
    }

    /// <summary>The column's distinct values, or with <paramref name="value"/> the matching rows.</summary>
    public async Task<FormEntryByColumnResult> ByColumnAsync(
        NpgsqlConnection connection, string key, string? value, IReadOnlyList<FormEntryColumnFilter>? filters, CancellationToken ct)
    {
        if (Find(key) is not { } column)
            return Result(FormEntryByColumnStatus.InvalidRequest, key, null, $"column '{key}' was not found on this table.");

        var where = new List<(string Column, string Value)>();
        foreach (var filter in filters ?? [])
        {
            var name = string.IsNullOrWhiteSpace(filter.ColumnName) ? filter.ColumnId : filter.ColumnName;
            if (Find(name) is not { } found)
                return Result(FormEntryByColumnStatus.InvalidRequest, key, column, $"filter column '{name}' was not found on this table.");
            where.Add((found, filter.ColumnValue ?? string.Empty));
        }

        if (string.IsNullOrWhiteSpace(value))
            return Result(FormEntryByColumnStatus.Found, key, column) with { Values = await DistinctAsync(connection, column, where, ct) };

        where.Insert(0, (column, value));
        var rows = await RowsAsync(connection, where, null, 0, ct);
        return rows.Count == 0
            ? Result(FormEntryByColumnStatus.NotFound, key, column, "no rows match the given column value.")
            : Result(FormEntryByColumnStatus.Found, key, column) with { Entries = rows };
    }

    private FormEntryByColumnResult Result(FormEntryByColumnStatus status, string key, string? column, string? message = null) =>
        new(status, message, FormId, key, column, null);

    /// <summary>The key of a column given by its key or label.</summary>
    private string? Find(string? name)
    {
        var text = name?.Trim();
        return (_columns.FirstOrDefault(c => c.Key == text)
            ?? _columns.FirstOrDefault(c => string.Equals(c.Label.Trim(), text, StringComparison.OrdinalIgnoreCase)
                || string.Equals(c.Key, text, StringComparison.OrdinalIgnoreCase)))?.Key;
    }

    private static string WhereSql(IReadOnlyList<(string Column, string Value)> where) =>
        string.Concat(where.Select((_, i) => $" AND lower(btrim(data ->> @C{i}::text)) = lower(btrim(@V{i}::text))"));

    private static void Bind(NpgsqlCommand cmd, IReadOnlyList<(string Column, string Value)> where)
    {
        for (var i = 0; i < where.Count; i++)
        {
            cmd.Parameters.AddWithValue($"@C{i}", where[i].Column);
            cmd.Parameters.AddWithValue($"@V{i}", where[i].Value);
        }
    }

    private async Task<IReadOnlyList<string>> DistinctAsync(
        NpgsqlConnection connection, string column, IReadOnlyList<(string, string)> where, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand($"""
            SELECT DISTINCT data ->> @Key::text AS v FROM workflow.data_table_rows
            WHERE table_id = @Table AND btrim(COALESCE(data ->> @Key::text, '')) <> ''{WhereSql(where)} ORDER BY v;
            """, connection) { CommandTimeout = 120 };
        cmd.Parameters.AddWithValue("@Table", _id);
        cmd.Parameters.AddWithValue("@Key", column);
        Bind(cmd, where);
        var values = new List<string>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            values.Add(reader.GetString(0));
        return values;
    }

    private async Task<List<Dictionary<string, object?>>> RowsAsync(
        NpgsqlConnection connection, IReadOnlyList<(string, string)> where, int? limit, long offset, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand($"""
            SELECT id, data::text FROM workflow.data_table_rows
            WHERE table_id = @Table{WhereSql(where)} ORDER BY row_no LIMIT @Limit OFFSET @Offset;
            """, connection) { CommandTimeout = 120 };
        cmd.Parameters.AddWithValue("@Table", _id);
        cmd.Parameters.Add(new NpgsqlParameter("@Limit", NpgsqlTypes.NpgsqlDbType.Bigint) { Value = limit is { } n ? (long)n : DBNull.Value });
        cmd.Parameters.AddWithValue("@Offset", offset);
        Bind(cmd, where);
        var keys = _columns.Select(c => c.Key).ToHashSet(StringComparer.Ordinal);
        var rows = new List<Dictionary<string, object?>>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
            foreach (var (key, cell) in DataTableService.ParseValues(reader.GetString(1)))
            {
                if (keys.Contains(key))
                    row[key] = cell;
            }

            row["item_id"] = reader.GetGuid(0);
            rows.Add(row);
        }

        return rows;
    }

    private static string FieldType(string columnType) => columnType switch
    {
        "LONG_TEXT" => "LONG_TEXT",
        "NUMBER" or "CURRENCY" => "NUMBER",
        "DATE" => "DATE",
        "DATETIME" => "DATE_TIME",
        _ => "SHORT_TEXT",
    };
}
