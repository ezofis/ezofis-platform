using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Which forms read which tables (workflow.data_table_form_links), written each time a form is saved, so that rights, "used by"
/// and a push from Sandbox need not open every form's design.
/// </summary>
public sealed class FormTableLinkStore(ITenantContext tenant, ICurrentUserProvider user) : IFormTableAccess
{
    public async Task<IReadOnlySet<string>?> LimitAsync(Guid tableId, CancellationToken cancellationToken = default)
    {
        var tenantId = tenant.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
        if (user.IsAdmin)
            return null;
        await using var connection = new NpgsqlConnection(tenant.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        return await CanViewAsync(connection, tenantId, user, tableId, cancellationToken)
            ? null
            : await ColumnsReadAsync(connection, tableId, cancellationToken);
    }

    /// <summary>
    /// A form shows a table's values to everyone who fills it in, so only someone who may view the table can link it.
    /// Links the form already has stay: another person may save the form.
    /// </summary>
    public static async Task RequireViewAsync(
        NpgsqlConnection connection, Guid tenantId, ICurrentUserProvider user, string? formId,
        IReadOnlyDictionary<Guid, IReadOnlySet<string>> links, CancellationToken ct)
    {
        if (links.Count == 0 || user.IsAdmin)
            return;
        var known = formId is null ? [] : await LinksOfAsync(connection, [formId], ct);
        foreach (var (tableId, columns) in links)
        {
            // A new column of a linked table is new data too.
            var had = known.Where(k => k.TableId == tableId).ToList();
            if (had.Count > 0 && columns.All(c => had[0].Columns.Contains(c, StringComparer.OrdinalIgnoreCase)))
                continue;
            if (!await CanViewAsync(connection, tenantId, user, tableId, ct))
                throw new InvalidOperationException(
                    "A field reads a table you don't have access to. Ask for access in Settings > Tables, or choose another table.");
        }
    }

    public static async Task ReplaceAsync(
        NpgsqlConnection connection, string formId, IReadOnlyDictionary<Guid, IReadOnlySet<string>> links, CancellationToken ct)
    {
        if (!await ExistAsync(connection, ct))
        {
            if (links.Count == 0)
                return;
            await using var ensure = new NpgsqlCommand(DataTableSchemaSql.Ensure, connection) { CommandTimeout = 900 };
            await ensure.ExecuteNonQueryAsync(ct);
        }

        await using var tx = await connection.BeginTransactionAsync(ct);
        await using (var clear = new NpgsqlCommand("DELETE FROM workflow.data_table_form_links WHERE form_id = @Form;", connection, tx))
        {
            clear.Parameters.AddWithValue("@Form", formId.ToLowerInvariant());
            await clear.ExecuteNonQueryAsync(ct);
        }

        foreach (var (tableId, columns) in links)
        {
            await using var add = new NpgsqlCommand(
                "INSERT INTO workflow.data_table_form_links (table_id, form_id, columns) VALUES (@Table, @Form, @Columns);", connection, tx);
            add.Parameters.AddWithValue("@Table", tableId);
            add.Parameters.AddWithValue("@Form", formId.ToLowerInvariant());
            add.Parameters.AddWithValue("@Columns", columns.ToArray());
            await add.ExecuteNonQueryAsync(ct);
        }

        await tx.CommitAsync(ct);
    }

    public static async Task<IReadOnlyList<(Guid TableId, string FormId, string[] Columns)>> LinksOfAsync(
        NpgsqlConnection connection, IReadOnlyCollection<string> formIds, CancellationToken ct)
    {
        var links = new List<(Guid, string, string[])>();
        if (formIds.Count == 0 || !await ExistAsync(connection, ct))
            return links;
        await using var cmd = new NpgsqlCommand(
            "SELECT table_id, form_id, columns FROM workflow.data_table_form_links WHERE form_id = ANY(@Forms);", connection);
        cmd.Parameters.AddWithValue("@Forms", formIds.Select(f => f.ToLowerInvariant()).ToArray());
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            links.Add((reader.GetGuid(0), reader.GetString(1), reader.GetFieldValue<string[]>(2)));
        return links;
    }

    /// <summary>Gives the pushed forms the links they have in <paramref name="src"/>.</summary>
    public static async Task CopyAsync(
        NpgsqlConnection src, NpgsqlConnection dst, IReadOnlyCollection<string> formIds, CancellationToken ct)
    {
        var links = await LinksOfAsync(src, formIds, ct);
        foreach (var formId in formIds)
        {
            var own = links.Where(l => l.FormId == formId.ToLowerInvariant()).ToDictionary(
                l => l.TableId, l => (IReadOnlySet<string>)l.Columns.ToHashSet(StringComparer.OrdinalIgnoreCase));
            await ReplaceAsync(dst, formId, own, ct);
        }
    }

    /// <summary>The forms, not the deleted ones, with a field that reads the table.</summary>
    public static async Task<IReadOnlyList<DataTableUsedByFormDto>> FormsReadingAsync(
        NpgsqlConnection connection, Guid tableId, CancellationToken ct)
    {
        var forms = new List<DataTableUsedByFormDto>();
        if (!await HasFormsAsync(connection, ct))
            return forms;
        await using var cmd = new NpgsqlCommand("""
            SELECT f.id::text, f.name FROM workflow.data_table_form_links l
            JOIN dbo."wForm" f ON lower(f.id::text) = l.form_id AND NOT COALESCE(f."isDeleted", false)
            WHERE l.table_id = @Table ORDER BY f.name;
            """, connection);
        cmd.Parameters.AddWithValue("@Table", tableId);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            forms.Add(new DataTableUsedByFormDto(reader.GetString(0), reader.GetString(1)));
        return forms;
    }

    private static async Task<IReadOnlySet<string>> ColumnsReadAsync(NpgsqlConnection connection, Guid tableId, CancellationToken ct)
    {
        var columns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!await HasFormsAsync(connection, ct))
            return columns;
        await using var cmd = new NpgsqlCommand("""
            SELECT DISTINCT unnest(l.columns) FROM workflow.data_table_form_links l
            JOIN dbo."wForm" f ON lower(f.id::text) = l.form_id AND NOT COALESCE(f."isDeleted", false)
            WHERE l.table_id = @Table;
            """, connection);
        cmd.Parameters.AddWithValue("@Table", tableId);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            columns.Add(reader.GetString(0));
        return columns;
    }

    private static async Task<bool> CanViewAsync(
        NpgsqlConnection connection, Guid tenantId, ICurrentUserProvider user, Guid tableId, CancellationToken ct)
    {
        if (user.GetUserId() is not { } userId || !await IsTrueAsync(connection, "to_regclass('workflow.data_table_access') IS NOT NULL", ct))
            return false;

        var groups = await DataTableService.LoadUserGroupIdsAsync(connection, userId, ct);
        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM workflow.data_tables t
            WHERE t.id = @Table AND t.tenant_id = @Tenant AND NOT t.is_deleted
              AND (t.created_by = @User OR EXISTS (
                    SELECT 1 FROM workflow.data_table_access a
                    WHERE a.table_id = t.id AND (a.can_view OR a.can_add OR a.can_edit OR a.can_delete)
                      AND ((a.principal_type = 'USER' AND a.principal_id = @User)
                        OR (a.principal_type = 'GROUP' AND a.principal_id = ANY(@Groups)))));
            """, connection);
        cmd.Parameters.AddWithValue("@Table", tableId);
        cmd.Parameters.AddWithValue("@Tenant", tenantId);
        cmd.Parameters.AddWithValue("@User", userId);
        cmd.Parameters.AddWithValue("@Groups", groups.ToArray());
        return await cmd.ExecuteScalarAsync(ct) is not null;
    }

    private static Task<bool> ExistAsync(NpgsqlConnection connection, CancellationToken ct) =>
        IsTrueAsync(connection, "to_regclass('workflow.data_table_form_links') IS NOT NULL", ct);

    private static Task<bool> HasFormsAsync(NpgsqlConnection connection, CancellationToken ct) => IsTrueAsync(
        connection, "to_regclass('workflow.data_table_form_links') IS NOT NULL AND to_regclass('dbo.\"wForm\"') IS NOT NULL", ct);

    private static async Task<bool> IsTrueAsync(NpgsqlConnection connection, string condition, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand($"SELECT {condition};", connection);
        return await cmd.ExecuteScalarAsync(ct) is true;
    }
}
