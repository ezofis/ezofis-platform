using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Rows agents add and update. An agent may change a table only when someone who manages the table allowed it; it never deletes.
/// Every change, saved or not, is kept in workflow.data_table_agent_changes with the old and new values.
/// </summary>
public sealed partial class DataTableService
{
    /// <summary>The most changes one agent run can save.</summary>
    private const int MaxAgentChanges = 20;

    public async Task<IReadOnlyList<string>?> ListAgentWritersAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        RequireManage(table);

        var agents = new List<string>();
        await using var cmd = new NpgsqlCommand(
            "SELECT agent FROM workflow.data_table_agent_writers WHERE table_id = @TableId ORDER BY agent;", connection);
        cmd.Parameters.AddWithValue("@TableId", id);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            agents.Add(reader.GetString(0));
        return agents;
    }

    public async Task<bool> SetAgentWriterAsync(
        Guid tenantId, DataTableCaller caller, Guid id, string agent, bool allowed, CancellationToken cancellationToken = default)
    {
        var slug = (agent ?? string.Empty).Trim();
        if (slug.Length is 0 or > 80)
            throw new ArgumentException("Name the agent.");
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return false;
        RequireManage(table);
        if (allowed && !AgentsCanWrite(table.Source.Type))
            throw new ArgumentException("Agents can read this table but not change it.");

        await using var cmd = new NpgsqlCommand(
            allowed
                ? """
                  INSERT INTO workflow.data_table_agent_writers (table_id, agent, allowed_by) VALUES (@TableId, @Agent, @UserId)
                  ON CONFLICT (table_id, agent) DO NOTHING;
                  """
                : "DELETE FROM workflow.data_table_agent_writers WHERE table_id = @TableId AND agent = @Agent;",
            connection);
        cmd.Parameters.AddWithValue("@TableId", id);
        cmd.Parameters.AddWithValue("@Agent", slug);
        if (allowed)
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        return true;
    }

    public async Task<IReadOnlyList<DataTableAgentResult>> ApplyAgentChangesAsync(
        Guid tenantId, string agent, string runId, IReadOnlyList<DataTableAgentChange> changes,
        IReadOnlySet<Guid>? mayAddTo = null, CancellationToken cancellationToken = default)
    {
        var results = new List<DataTableAgentResult>();
        if (changes.Count == 0)
            return results;
        await using var connection = await OpenAsync(cancellationToken);
        // The platform loads the table as itself: what the agent may do is decided by data_table_agent_writers.
        var platform = new DataTableCaller(Guid.Empty, true);
        var changed = new HashSet<Guid>();

        for (var seq = 0; seq < changes.Count && seq < MaxAgentChanges; seq++)
        {
            var change = changes[seq];
            if (!Guid.TryParse(change.TableId, out var tableId))
                continue;
            var table = await LoadAsync(connection, tenantId, platform, tableId, cancellationToken);
            if (table is null)
            {
                results.Add(Result(change, change.Table, "The table no longer exists."));
                continue;
            }

            await EnsureStorageAsync(connection, tableId, cancellationToken);
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);
            // One agent change to a table at a time, so two runs can't both add the same key.
            await using (var gate = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtext(@Key));", connection, tx))
            {
                gate.Parameters.AddWithValue("@Key", "agent-write:" + tableId.ToString("N"));
                await gate.ExecuteNonQueryAsync(cancellationToken);
            }

            // A job that runs twice must not save a run's changes twice.
            await using (var seen = new NpgsqlCommand(
                "SELECT 1 FROM workflow.data_table_agent_changes WHERE table_id = @TableId AND run_id = @RunId AND seq = @Seq;",
                connection, tx))
            {
                seen.Parameters.AddWithValue("@TableId", tableId);
                seen.Parameters.AddWithValue("@RunId", runId);
                seen.Parameters.AddWithValue("@Seq", seq);
                if (await seen.ExecuteScalarAsync(cancellationToken) is not null)
                    continue;
            }

            var allowed = change.Action == "add" && mayAddTo?.Contains(tableId) == true;
            var outcome = await ApplyOneAsync(connection, tx, table, tableId, agent, change, allowed, cancellationToken);
            await RecordAsync(connection, tx, tableId, agent, runId, seq, change, outcome, cancellationToken);
            await tx.CommitAsync(cancellationToken);
            results.Add(Result(change, table.Name, outcome.Reason));
            if (outcome.Reason is null)
                changed.Add(tableId);
        }

        foreach (var tableId in changed)
            await RefreshOpenRequestsAsync(connection, tableId);
        return results;
    }

    private sealed record AgentWrite(string? Reason, Guid? RowId = null, string? Old = null, string? New = null);

    private static async Task<AgentWrite> ApplyOneAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, DataTableDto table, Guid tableId, string agent,
        DataTableAgentChange change, bool allowed, CancellationToken cancellationToken)
    {
        if (!allowed)
        {
            await using var may = new NpgsqlCommand(
                "SELECT 1 FROM workflow.data_table_agent_writers WHERE table_id = @TableId AND agent = @Agent;", connection, tx);
            may.Parameters.AddWithValue("@TableId", tableId);
            may.Parameters.AddWithValue("@Agent", agent);
            if (await may.ExecuteScalarAsync(cancellationToken) is null)
                return new("This agent is not allowed to change this table.");
        }

        if (!AgentsCanWrite(table.Source.Type))
            return new("Agents can read this table but not change it.");
        if (change.Action is not ("add" or "update"))
            return new("Agents can only add and update rows.");
        var key = table.Columns.FirstOrDefault(c => c.Key == change.Key);
        if (key is null)
            return new("The table no longer has the key column.");
        if (change.Values.Keys.Any(k => table.Columns.All(c => c.Key != k)))
            return new("A column no longer exists.");
        var keyValue = change.KeyValue.Trim();
        if (keyValue.Length == 0)
            return new($"{key.Label} is empty.");

        var found = new List<(Guid Id, string Data)>();
        await using (var cmd = new NpgsqlCommand(
            """
            SELECT id, data::text FROM workflow.data_table_rows
            WHERE table_id = @TableId AND lower(btrim(data ->> @Column::text)) = lower(@Value) LIMIT 2;
            """, connection, tx))
        {
            cmd.Parameters.AddWithValue("@TableId", tableId);
            cmd.Parameters.AddWithValue("@Column", key.Key);
            cmd.Parameters.AddWithValue("@Value", keyValue);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                found.Add((reader.GetGuid(0), reader.GetString(1)));
        }

        var adding = change.Action == "add";
        if (adding && found.Count > 0)
            return new($"A row with {key.Label} \"{keyValue}\" already exists.");
        if (!adding && found.Count != 1)
            return new(found.Count == 0
                ? $"No row has {key.Label} \"{keyValue}\"."
                : $"More than one row has {key.Label} \"{keyValue}\".");

        // An update changes only the columns the agent gave; the key stays as it is written in the row.
        var values = adding
            ? new Dictionary<string, object?>()
            : (JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(found[0].Data, JsonOptions) ?? [])
                .ToDictionary(kv => kv.Key, kv => (object?)kv.Value);
        foreach (var (column, value) in change.Values)
            if (adding || column != key.Key)
                values[column] = value;

        string data;
        try
        {
            data = JsonSerializer.Serialize(NormalizeRow(table.Columns, values), JsonOptions);
        }
        catch (ArgumentException ex)
        {
            return new(ex.Message);
        }

        var rowId = adding ? Guid.NewGuid() : found[0].Id;
        await using (var save = new NpgsqlCommand(
            adding
                ? """
                  INSERT INTO workflow.data_table_rows (id, table_id, data, created_at_utc, modified_at_utc, modified_agent)
                  VALUES (@Id, @TableId, @Data, now(), now(), @Agent);
                  """
                : """
                  UPDATE workflow.data_table_rows SET data = @Data, modified_by = NULL, modified_agent = @Agent, modified_via = NULL, modified_at_utc = now()
                  WHERE id = @Id AND table_id = @TableId;
                  """,
            connection, tx))
        {
            save.Parameters.AddWithValue("@Id", rowId);
            save.Parameters.AddWithValue("@TableId", tableId);
            save.Parameters.AddWithValue("@Data", NpgsqlDbType.Jsonb, data);
            save.Parameters.AddWithValue("@Agent", agent);
            await save.ExecuteNonQueryAsync(cancellationToken);
        }

        await TouchTableAsync(connection, tableId, Guid.Empty, adding ? 1 : 0, cancellationToken, tx);
        return new(null, rowId, adding ? null : found[0].Data, data);
    }

    private static async Task RecordAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, string agent, string runId, int seq,
        DataTableAgentChange change, AgentWrite write, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO workflow.data_table_agent_changes
                (id, table_id, row_id, agent, run_id, seq, action, old_data, new_data, applied, reason)
            VALUES (@Id, @TableId, @RowId, @Agent, @RunId, @Seq, @Action, @Old, @New, @Applied, @Reason);
            """, connection, tx);
        cmd.Parameters.AddWithValue("@Id", Guid.NewGuid());
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.Add(new NpgsqlParameter("@RowId", NpgsqlDbType.Uuid) { Value = (object?)write.RowId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Agent", agent);
        cmd.Parameters.AddWithValue("@RunId", runId);
        cmd.Parameters.AddWithValue("@Seq", seq);
        cmd.Parameters.AddWithValue("@Action", change.Action == "add" ? "add" : "update");
        cmd.Parameters.Add(new NpgsqlParameter("@Old", NpgsqlDbType.Jsonb) { Value = (object?)write.Old ?? DBNull.Value });
        // A refused change keeps what the agent asked for.
        cmd.Parameters.Add(new NpgsqlParameter("@New", NpgsqlDbType.Jsonb)
        {
            Value = write.New ?? JsonSerializer.Serialize(change.Values, JsonOptions)
        });
        cmd.Parameters.AddWithValue("@Applied", write.Reason is null);
        cmd.Parameters.Add(new NpgsqlParameter("@Reason", NpgsqlDbType.Text) { Value = (object?)write.Reason ?? DBNull.Value });
        await cmd.ExecuteNonQueryAsync(cancellationToken);

        // The table's own change log shows only what was saved.
        if (write.Reason is null)
            await LogChangeAsync(connection, tx, tableId, write.RowId, change.Action == "add" ? "add" : "update", null, agent, runId,
                null, write.Old, write.New, null, null, cancellationToken);
    }

    private static DataTableAgentResult Result(DataTableAgentChange change, string tableName, string? reason) =>
        new(tableName, change.Action, change.KeyValue, reason is null, reason);

    /// <summary>Synced tables follow their source, and SLA tables drive workflow deadlines.</summary>
    private static bool AgentsCanWrite(string sourceType) =>
        !DataTableSourceTypes.IsSynced(sourceType) && !string.Equals(sourceType, "SLA", StringComparison.OrdinalIgnoreCase);

    private static void RequireManage(DataTableDto table)
    {
        if (!table.Permissions.CanManage)
            throw new DataTableForbiddenException("Only someone who manages this table can say which agents may change it.");
    }
}
