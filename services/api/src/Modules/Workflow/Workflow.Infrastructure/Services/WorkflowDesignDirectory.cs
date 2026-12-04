using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Design;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Users, groups and open requests from the tenant database, for the design routes.</summary>
public sealed class WorkflowDesignDirectory : IWorkflowDesignDirectory
{
    private readonly ITenantContext _tenantContext;

    public WorkflowDesignDirectory(ITenantContext tenantContext) => _tenantContext = tenantContext;

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connection = new NpgsqlConnection(_tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved."));
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    public Task<IReadOnlyDictionary<string, DesignPrincipal>> FindUsersAsync(IReadOnlyCollection<string> idsOrEmails, CancellationToken cancellationToken = default) =>
        FindAsync("""
            SELECT v, u."Id", COALESCE(NULLIF(u."DisplayName", ''), u."Email")
            FROM unnest(@Values) v
            JOIN users."Users" u ON u."IsDeleted" = false AND (u."Id"::text = lower(v) OR lower(u."Email") = lower(v));
            """, idsOrEmails, cancellationToken);

    public Task<IReadOnlyDictionary<string, DesignPrincipal>> FindGroupsAsync(IReadOnlyCollection<string> idsOrNames, CancellationToken cancellationToken = default) =>
        FindAsync("""
            SELECT v, g."Id", g."Name"
            FROM unnest(@Values) v
            JOIN users."Groups" g ON g."IsDeleted" = false AND (g."Id"::text = lower(v) OR lower(g."Name") = lower(v));
            """, idsOrNames, cancellationToken);

    private async Task<IReadOnlyDictionary<string, DesignPrincipal>> FindAsync(string sql, IReadOnlyCollection<string> values, CancellationToken cancellationToken)
    {
        var found = new Dictionary<string, DesignPrincipal>(StringComparer.Ordinal);
        if (values.Count == 0)
            return found;
        await using var connection = await OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("@Values", values.ToArray());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            found.TryAdd(reader.GetString(0), new DesignPrincipal(reader.GetGuid(1), reader.GetString(2)));
        return found;
    }

    public async Task<int?> CountOpenRequestsAsync(Guid workflowId, CancellationToken cancellationToken = default)
    {
        try
        {
            await using var connection = await OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand("""
                SELECT COUNT(*) FROM workflow."WorkflowInstanceLookup"
                WHERE "WorkflowId" = @WorkflowId AND "Status" IN (0, 1) AND "IsArchived" = false;
                """, connection);
            command.Parameters.AddWithValue("@WorkflowId", workflowId);
            return Convert.ToInt32(await command.ExecuteScalarAsync(cancellationToken));
        }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.UndefinedColumn)
        {
            return null; // No request has ever been raised in this tenant.
        }
    }
}
