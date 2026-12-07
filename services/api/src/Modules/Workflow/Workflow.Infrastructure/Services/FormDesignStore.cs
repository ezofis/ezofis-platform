using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Reads who uses a form and holds the per-form write lock. No tables of its own.</summary>
public sealed class FormDesignStore : IFormDesignStore
{
    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowJsonStorageService _workflowJson;

    public FormDesignStore(ITenantContext tenantContext, IWorkflowJsonStorageService workflowJson)
    {
        _tenantContext = tenantContext;
        _workflowJson = workflowJson;
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connection = new NpgsqlConnection(_tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved."));
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private sealed class Lock(NpgsqlConnection connection, NpgsqlTransaction transaction) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            // Ending the transaction frees the lock.
            await transaction.DisposeAsync();
            await connection.DisposeAsync();
        }
    }

    public async Task<IAsyncDisposable> LockAsync(string formId, CancellationToken cancellationToken = default)
    {
        var connection = await OpenAsync(cancellationToken);
        try
        {
            var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtext(@Key));", connection, transaction) { CommandTimeout = 30 };
            cmd.Parameters.AddWithValue("@Key", "form-design:" + formId.Trim().ToLowerInvariant());
            await cmd.ExecuteNonQueryAsync(cancellationToken);
            return new Lock(connection, transaction);
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
    }

    private static async Task<bool> ExistsAsync(NpgsqlConnection connection, string table, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("SELECT to_regclass(@Table) IS NOT NULL;", connection);
        cmd.Parameters.AddWithValue("@Table", table);
        return await cmd.ExecuteScalarAsync(cancellationToken) is true;
    }

    public async Task<IReadOnlyList<FormDesignWorkflow>> WorkflowsUsingAsync(string formId, CancellationToken cancellationToken = default)
    {
        var rows = new List<(Guid Id, string Name, bool Published, string? FormId)>();
        await using (var connection = await OpenAsync(cancellationToken))
        {
            if (!await ExistsAsync(connection, "workflow.\"Workflows\"", cancellationToken))
                return [];
            await using var cmd = new NpgsqlCommand(
                """SELECT "Id", "Name", "Status", "FormId" FROM workflow."Workflows" WHERE "IsDeleted" = false ORDER BY "Name";""",
                connection);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                rows.Add((reader.GetGuid(0), reader.GetString(1), reader.GetInt32(2) == 1, reader.IsDBNull(3) ? null : reader.GetValue(3).ToString()));
        }

        var result = new List<FormDesignWorkflow>();
        foreach (var row in rows)
        {
            // A form can be the start form (the column) or sit in a stage's settings (only in the definition).
            var json = await _workflowJson.GetWorkflowJsonAsync(row.Id, cancellationToken) ?? "";
            if (string.Equals(row.FormId, formId, StringComparison.OrdinalIgnoreCase) || json.Contains(formId, StringComparison.OrdinalIgnoreCase))
                result.Add(new FormDesignWorkflow(row.Id, row.Name, row.Published, row.FormId, json));
        }

        return result;
    }

    public async Task<IReadOnlyList<FormDesignReport>> ReportsUsingAsync(string formId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        if (!await ExistsAsync(connection, "reporting.\"ReportDefinitions\"", cancellationToken))
            return [];
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Id", "Name", "ConfigJson" FROM reporting."ReportDefinitions"
            WHERE "IsDeleted" = false AND "TenantId" = @TenantId AND lower("SourceFormId") = lower(@FormId);
            """,
            connection);
        cmd.Parameters.AddWithValue("@TenantId", _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required."));
        cmd.Parameters.AddWithValue("@FormId", formId);
        var result = new List<FormDesignReport>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            result.Add(new FormDesignReport(reader.GetGuid(0), reader.GetString(1), reader.GetString(2)));
        return result;
    }
}
