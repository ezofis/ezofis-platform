using Npgsql;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Copies the tables a workflow's agent steps and form fields read (a PO master) between a sandbox and its App, with the workflow. Like a form,
/// a table goes over as setup only: same id, its columns and source, no rows. A table the other side already has is left as it
/// is: its rows, columns and access belong to the people there.
/// </summary>
public static class DataTableSetupCopy
{
    private const string TablesExist = "SELECT to_regclass('workflow.data_tables') IS NOT NULL;";

    /// <summary>Id, name and source settings of those of the tables that exist. A tenant that never used tables has none.</summary>
    public static async Task<IReadOnlyList<(Guid Id, string Name, string Source)>> FindAsync(
        NpgsqlConnection connection, IReadOnlyCollection<Guid> ids, CancellationToken ct)
    {
        var found = new List<(Guid, string, string)>();
        if (ids.Count == 0 || !await HasTablesAsync(connection, ct)) return found;
        await using var cmd = new NpgsqlCommand(
            "SELECT id, name, COALESCE(source_config_json::text, '') FROM workflow.data_tables WHERE id = ANY(@Ids) AND NOT is_deleted ORDER BY name;", connection);
        cmd.Parameters.AddWithValue("@Ids", ids.ToArray());
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            found.Add((reader.GetGuid(0), reader.GetString(1), reader.GetString(2)));
        return found;
    }

    /// <summary>
    /// Creates the missing tables in <paramref name="dst"/>. <paramref name="rewrite"/> turns the sandbox's tenant and user ids into the
    /// App's. <paramref name="notes"/> gets a line for each new table (it is empty) and each one deleted on the other side.
    /// </summary>
    public static async Task<int> CopyAsync(
        NpgsqlConnection src, NpgsqlConnection dst, IReadOnlyCollection<Guid> ids, Func<string, string> rewrite, List<string> notes, CancellationToken ct)
    {
        var tables = await FindAsync(src, ids, ct);
        if (tables.Count == 0) return 0;
        await using (var ensure = new NpgsqlCommand(DataTableSchemaSql.Ensure, dst) { CommandTimeout = 900 })
            await ensure.ExecuteNonQueryAsync(ct);

        var created = 0;
        foreach (var (id, name, _) in tables)
        {
            if (await IsDeletedAsync(dst, id, ct) is { } isDeleted)
            {
                if (isDeleted)
                    notes.Add($"The table \"{name}\" is deleted there: restore it in Settings > Tables, or the steps and form fields that read it will not work.");
                continue;
            }
            await InsertAsync(dst, rewrite(await ReadAsync(src, id, ct)), ct);
            await using (var storage = new NpgsqlCommand(DataTableSchemaSql.EnsureStorage(id), dst) { CommandTimeout = 300 })
                await storage.ExecuteNonQueryAsync(ct);
            notes.Add($"The table \"{name}\" was created without rows: add or import them in Settings > Tables.");
            created++;
        }
        return created;
    }

    private static async Task<bool> HasTablesAsync(NpgsqlConnection connection, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(TablesExist, connection);
        return await cmd.ExecuteScalarAsync(ct) is true;
    }

    /// <summary>Null when there is no such table.</summary>
    private static async Task<bool?> IsDeletedAsync(NpgsqlConnection connection, Guid id, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("SELECT is_deleted FROM workflow.data_tables WHERE id = @Id;", connection);
        cmd.Parameters.AddWithValue("@Id", id);
        return await cmd.ExecuteScalarAsync(ct) as bool?;
    }

    private static async Task<string> ReadAsync(NpgsqlConnection src, Guid id, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("SELECT row_to_json(t)::text FROM workflow.data_tables t WHERE id = @Id;", src);
        cmd.Parameters.AddWithValue("@Id", id);
        return (string)(await cmd.ExecuteScalarAsync(ct))!;
    }

    private static async Task InsertAsync(NpgsqlConnection dst, string json, CancellationToken ct)
    {
        // Named columns: the row count, last sync and dates start fresh.
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO workflow.data_tables
                (id, tenant_id, name, description, columns_json, source_type, source_config_json, sync_interval_minutes, created_by, modified_by)
            SELECT id, tenant_id, name, description, columns_json, source_type, source_config_json, sync_interval_minutes, created_by, modified_by
            FROM json_populate_record(NULL::workflow.data_tables, @Json::json)
            ON CONFLICT (id) DO NOTHING;
            """, dst);
        cmd.Parameters.AddWithValue("@Json", json);
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
