using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// The change log of a table (workflow.data_table_changes): who changed rows (a person, an agent, the system), how
/// (web app or MCP, with the client and key hint) and the old and new values. Written in the same transaction as the change.
/// </summary>
public sealed partial class DataTableService
{
    /// <summary>Longer deletes are logged as one entry with the number of rows, not row by row.</summary>
    private const int MaxLoggedDeletes = 5000;

    private const int MaxChangePageSize = 200;

    /// <summary>"via MCP (Claude, key …a1b2)" when this request came through the MCP server; otherwise null.</summary>
    private string? ViaText => Clip(_via?.Current?.Describe(), 160);

    private static string? Clip(string? text, int max) => text is { Length: > 0 } && text.Length > max ? text[..max] : text;

    /// <summary>The row as just saved, with the name of the person who saved it and how.</summary>
    private async Task<DataTableRowDto> SavedRowAsync(
        NpgsqlConnection connection, Guid rowId, IReadOnlyDictionary<string, object?> data, Guid userId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            "SELECT COALESCE(NULLIF(\"DisplayName\", ''), \"Email\") FROM users.\"Users\" WHERE \"Id\" = @UserId;", connection);
        cmd.Parameters.AddWithValue("@UserId", userId);
        var name = await cmd.ExecuteScalarAsync(cancellationToken) as string;
        return new DataTableRowDto(rowId, data, DateTime.UtcNow, name, ChangedBy(name, null, ViaText));
    }

    /// <summary>Reads like "Ana Lopez via MCP (Claude, key …a1b2)" or "Agent price-updater"; null when nobody is known.</summary>
    internal static string? ChangedBy(string? userName, string? agent, string? via) =>
        !string.IsNullOrWhiteSpace(agent) ? $"Agent {agent}"
        : string.IsNullOrWhiteSpace(userName) ? null
        : string.IsNullOrWhiteSpace(via) ? userName
        : $"{userName} {via}";

    private static async Task LogChangeAsync(
        NpgsqlConnection connection, NpgsqlTransaction? tx, Guid tableId, Guid? rowId, string action, Guid? userId,
        string? agent, string? runId, string? via, string? oldData, string? newData, int? rowCount, string? note,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO workflow.data_table_changes
                (id, table_id, row_id, action, user_id, agent, run_id, via, old_data, new_data, row_count, note)
            VALUES (@Id, @TableId, @RowId, @Action, @UserId, @Agent, @RunId, @Via, @Old, @New, @Count, @Note);
            """, connection, tx);
        cmd.Parameters.AddWithValue("@Id", Guid.NewGuid());
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.Add(new NpgsqlParameter("@RowId", NpgsqlDbType.Uuid) { Value = (object?)rowId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Action", action);
        cmd.Parameters.Add(new NpgsqlParameter("@UserId", NpgsqlDbType.Uuid)
        {
            Value = userId is { } u && u != Guid.Empty ? u : DBNull.Value
        });
        cmd.Parameters.Add(new NpgsqlParameter("@Agent", NpgsqlDbType.Varchar) { Value = (object?)agent ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@RunId", NpgsqlDbType.Varchar) { Value = (object?)runId ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)via ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@Old", NpgsqlDbType.Jsonb) { Value = (object?)oldData ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@New", NpgsqlDbType.Jsonb) { Value = (object?)newData ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@Count", NpgsqlDbType.Integer) { Value = (object?)rowCount ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@Note", NpgsqlDbType.Text) { Value = (object?)note ?? DBNull.Value });
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task LogDeletedRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<(Guid Id, string Data)> removed, CancellationToken cancellationToken)
    {
        if (removed.Count == 0)
            return;
        if (removed.Count > MaxLoggedDeletes)
        {
            await LogChangeAsync(connection, tx, tableId, null, "delete", userId, null, null, via, null, null, removed.Count,
                "Deleted many rows at once; their values are not kept here.", cancellationToken);
            return;
        }

        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO workflow.data_table_changes (id, table_id, row_id, action, user_id, via, old_data)
            SELECT gen_random_uuid(), @TableId, t.id, 'delete', @UserId, @Via, t.old::jsonb
            FROM unnest(@Ids, @Old) AS t(id, old);
            """, connection, tx);
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.Add(new NpgsqlParameter("@UserId", NpgsqlDbType.Uuid) { Value = userId == Guid.Empty ? DBNull.Value : userId });
        cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)via ?? DBNull.Value });
        cmd.Parameters.Add(new NpgsqlParameter("@Ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = removed.Select(r => r.Id).ToArray() });
        cmd.Parameters.Add(new NpgsqlParameter("@Old", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = removed.Select(r => r.Data).ToArray() });
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<DataTableChangePageDto?> ListChangesAsync(
        Guid tenantId, DataTableCaller caller, Guid id, Guid? rowId, int page, int pageSize, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanView)
            throw new DataTableForbiddenException("You don't have access to this table.");

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, MaxChangePageSize);
        const string sql = """
            SELECT c.id, c.at_utc, c.action, c.row_id, COALESCE(NULLIF(u."DisplayName", ''), u."Email"), c.user_id,
                   c.agent, c.run_id, c.via, c.old_data::text, c.new_data::text, c.row_count, c.note,
                   COUNT(*) OVER() AS total
            FROM workflow.data_table_changes c
            LEFT JOIN users."Users" u ON u."Id" = c.user_id
            WHERE c.table_id = @TableId AND (@RowId::uuid IS NULL OR c.row_id = @RowId)
            ORDER BY c.at_utc DESC, c.id
            LIMIT @Limit OFFSET @Offset;
            """;
        var items = new List<DataTableChangeDto>();
        long total = 0;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@TableId", id);
            cmd.Parameters.Add(new NpgsqlParameter("@RowId", NpgsqlDbType.Uuid) { Value = (object?)rowId ?? DBNull.Value });
            cmd.Parameters.AddWithValue("@Limit", pageSize);
            cmd.Parameters.AddWithValue("@Offset", (page - 1) * pageSize);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                total = reader.GetInt64(13);
                var userName = reader.IsDBNull(4) ? null : reader.GetString(4);
                var agent = reader.IsDBNull(6) ? null : reader.GetString(6);
                var via = reader.IsDBNull(8) ? null : reader.GetString(8);
                items.Add(new DataTableChangeDto(
                    reader.GetGuid(0),
                    reader.GetDateTime(1),
                    reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetGuid(3),
                    ChangedBy(userName, agent, via) ?? (reader.IsDBNull(5) ? "System" : "A person who is no longer listed"),
                    agent,
                    reader.IsDBNull(7) ? null : reader.GetString(7),
                    via,
                    reader.IsDBNull(9) ? null : ParseValues(reader.GetString(9)),
                    reader.IsDBNull(10) ? null : ParseValues(reader.GetString(10)),
                    reader.IsDBNull(11) ? null : reader.GetInt32(11),
                    reader.IsDBNull(12) ? null : reader.GetString(12)));
            }
        }

        return new DataTableChangePageDto(items, (int)total, page, pageSize);
    }
}
