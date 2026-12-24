using Npgsql;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

public sealed partial class DataTableService
{
    public async Task<DataTableUsageDto?> UsageAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var existing = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (existing is null)
            return null;
        if (!existing.Permissions.CanManage)
            throw new DataTableForbiddenException("Only an Admin or the table's creator can see what uses this table.");
        return await FindUsageAsync(connection, tenantId, id, cancellationToken);
    }

    /// <summary>
    /// Agents link tables in their saved definition (data_tables); workflows save an SLA table, or the PO / vendor
    /// master of an agent step, as "table:{id}".
    /// Forms are found by the links kept when a form is saved. Archived agents are left out: they cannot run.
    /// </summary>
    private async Task<DataTableUsageDto> FindUsageAsync(
        NpgsqlConnection connection, Guid tenantId, Guid id, CancellationToken cancellationToken)
    {
        var agents = new Dictionary<string, DataTableUsedByAgentDto>(StringComparer.OrdinalIgnoreCase);
        await using (var cmd = new NpgsqlCommand(
            """
            SELECT a.name, a.slug, v.state, (l.link->'write') IS NOT NULL AND jsonb_typeof(l.link->'write') = 'object'
            FROM agents.agent_version v
            JOIN agents.agent a ON a.id = v.agent_id
            CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(v.definition->'data_tables') = 'array' THEN v.definition->'data_tables' ELSE '[]'::jsonb END
            ) AS l(link)
            WHERE a.tenant_id = @Tenant AND a.status <> 'archived' AND v.state IN ('draft', 'published')
              AND lower(l.link->>'table_id') = @Id;
            """, connection))
        {
            // The agents schema exists only once the agents service has set it up for the tenant.
            if (await SchemaExistsAsync(connection, cancellationToken))
            {
                cmd.Parameters.AddWithValue("@Tenant", tenantId.ToString());
                cmd.Parameters.AddWithValue("@Id", id.ToString().ToLowerInvariant());
                await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    var slug = reader.GetString(1);
                    var live = reader.GetString(2) == "published";
                    var writes = reader.GetBoolean(3);
                    agents.TryGetValue(slug, out var seen);
                    agents[slug] = new DataTableUsedByAgentDto(
                        reader.GetString(0), slug, live || (seen?.Live ?? false), writes || (seen?.Writes ?? false));
                }
            }
        }

        var writers = new List<string>();
        await using (var cmd = new NpgsqlCommand(
            "SELECT agent FROM workflow.data_table_agent_writers WHERE table_id = @Id ORDER BY agent;", connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                writers.Add(reader.GetString(0));
        }

        var workflows = new List<DataTableUsedByWorkflowDto>();
        if (_slaInsight is not null)
        {
            foreach (var row in await _slaInsight.GetFormUsageAsync(cancellationToken))
            {
                if (SlaDataTable.TryParse(row.FormId, out var tableId) && tableId == id)
                    workflows.Add(new DataTableUsedByWorkflowDto(row.WorkflowId, row.WorkflowName, row.StageName, row.Published));
            }
        }

        if (_workflows is not null)
        {
            foreach (var workflow in await _workflows.ListWorkflowsAsync(int.MaxValue, cancellationToken))
            {
                foreach (var step in WorkflowAgentTables.StepsReading(workflow.Json, id))
                    workflows.Add(new DataTableUsedByWorkflowDto(workflow.Id, workflow.Name, step, workflow.Live));
            }
        }

        return new DataTableUsageDto(agents.Values.OrderBy(a => a.Name).ToList(), workflows, writers,
            await FormTableLinkStore.FormsReadingAsync(connection, id, cancellationToken));
    }

    private static async Task<bool> SchemaExistsAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("SELECT to_regclass('agents.agent_version') IS NOT NULL;", connection);
        return (bool)(await cmd.ExecuteScalarAsync(cancellationToken) ?? false);
    }

    public async Task<IReadOnlyList<DataTableDeletedDto>> ListDeletedAsync(
        Guid tenantId, DataTableCaller caller, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT t.id, t.name, t.description, t.row_count, t.modified_at_utc, COALESCE(NULLIF(m."DisplayName", ''), m."Email")
            FROM workflow.data_tables t
            LEFT JOIN users."Users" m ON m."Id" = t.modified_by
            WHERE t.tenant_id = @TenantId AND t.is_deleted = true
              AND (@IsAdmin OR t.created_by = @UserId)
            ORDER BY t.modified_at_utc DESC
            LIMIT 200;
            """, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@IsAdmin", caller.IsAdmin);
        cmd.Parameters.AddWithValue("@UserId", caller.UserId);
        var items = new List<DataTableDeletedDto>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            items.Add(new DataTableDeletedDto(
                reader.GetGuid(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.GetInt32(3), reader.GetDateTime(4), reader.IsDBNull(5) ? null : reader.GetString(5)));
        }

        return items;
    }

    /// <summary>
    /// Only a table that is already deleted can go. Its rows, sharing and history go with it (ON DELETE CASCADE);
    /// the form links have no such rule.
    /// </summary>
    public async Task<bool> PurgeAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await using (var cmd = new NpgsqlCommand(
            """
            DELETE FROM workflow.data_tables
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = true
              AND (@IsAdmin OR created_by = @UserId);
            """, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.AddWithValue("@IsAdmin", caller.IsAdmin);
            if (await cmd.ExecuteNonQueryAsync(cancellationToken) == 0)
                return false;
        }

        await using (var links = new NpgsqlCommand(
            "DELETE FROM workflow.data_table_form_links WHERE table_id = @Id;", connection, tx))
        {
            links.Parameters.AddWithValue("@Id", id);
            await links.ExecuteNonQueryAsync(cancellationToken);
        }

        await tx.CommitAsync(cancellationToken);
        return true;
    }

    public async Task<DataTableDto?> RestoreAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        string name;
        int rows;
        await using (var cmd = new NpgsqlCommand(
            """
            UPDATE workflow.data_tables
            SET is_deleted = false, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = true
              AND (@IsAdmin OR created_by = @UserId)
            RETURNING name, row_count;
            """, connection))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            cmd.Parameters.AddWithValue("@IsAdmin", caller.IsAdmin);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            name = reader.GetString(0);
            rows = reader.GetInt32(1);
        }

        await LogChangeAsync(connection, null, id, null, "restore", caller.UserId, null, null, ViaText, null, null, rows,
            $"Restored \"{name}\" with {rows} rows", cancellationToken);
        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }
}
