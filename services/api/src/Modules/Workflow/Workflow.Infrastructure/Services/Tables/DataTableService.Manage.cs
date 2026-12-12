using Npgsql;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

public sealed partial class DataTableService
{
    /// <summary>True when this request came through the MCP server.</summary>
    private bool IsMcp => string.Equals(_via?.Current?.Via, "mcp", StringComparison.OrdinalIgnoreCase);

    public async Task<DataTableDto?> RenameAsync(
        Guid tenantId, DataTableCaller caller, Guid id, DataTableRenameDto request, CancellationToken cancellationToken = default)
    {
        var name = request.Name?.Trim();
        if (name is not null && name.Length == 0)
            throw new ArgumentException("Table name can't be empty.");
        if (name is { Length: > 200 })
            throw new ArgumentException("Table name must be 200 characters or fewer.");
        if (name is null && request.Description is null)
            throw new ArgumentException("Give a new name, a new description, or both.");

        await using var connection = await OpenAsync(cancellationToken);
        var existing = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (existing is null)
            return null;
        if (!existing.Permissions.CanManage)
            throw new DataTableForbiddenException("Only a tenant admin or the table's creator can rename this table.");

        var description = request.Description is null ? existing.Description : NullIfEmpty(request.Description.Trim());
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await using (var cmd = new NpgsqlCommand(
            """
            UPDATE workflow.data_tables
            SET name = @Name, description = @Description, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Name", name ?? existing.Name);
            cmd.Parameters.Add(new NpgsqlParameter("@Description", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)description ?? DBNull.Value });
            cmd.Parameters.AddWithValue("@UserId", caller.UserId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        var notes = new List<string>();
        if (name is not null && name != existing.Name)
            notes.Add($"Renamed from \"{existing.Name}\" to \"{name}\"");
        if (description != existing.Description)
            notes.Add("Description changed");
        if (notes.Count > 0)
            await LogChangeAsync(connection, tx, id, null, "rename", caller.UserId, null, null, ViaText, null, null, null,
                string.Join("; ", notes), cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return await LoadAsync(connection, tenantId, caller, id, cancellationToken);
    }
}
