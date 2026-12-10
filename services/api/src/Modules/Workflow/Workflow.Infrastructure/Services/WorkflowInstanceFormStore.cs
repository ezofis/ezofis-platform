using System.Collections.Concurrent;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// <see cref="IWorkflowInstanceFormStore"/> on <c>workflow.instance_forms</c> in the tenant database. The table is
/// ensured in code on first use; the same DDL is in scripts/postgres/Create_WorkflowInstanceForms.sql.
/// </summary>
public sealed class WorkflowInstanceFormStore : IWorkflowInstanceFormStore
{
    private static readonly ConcurrentDictionary<string, byte> TableEnsured = new(StringComparer.Ordinal);

    private readonly ITenantContext _tenantContext;

    public WorkflowInstanceFormStore(ITenantContext tenantContext) => _tenantContext = tenantContext;

    public async Task SaveAsync(
        Guid workflowId,
        Guid instanceId,
        IReadOnlyList<WorkflowInstanceFormWrite> forms,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        if (forms.Count == 0)
            return;

        await using var connection = await OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        // Tab order of a new row: after the rows the request already has.
        const string sql = """
            INSERT INTO workflow.instance_forms
                (instance_id, form_id, workflow_id, filled, form_values, sort_order, created_by, updated_by)
            VALUES (@instance_id, @form_id, @workflow_id, @filled, @form_values::jsonb, @sort_order, @user_id, @user_id)
            ON CONFLICT (instance_id, form_id) DO UPDATE SET
                filled      = EXCLUDED.filled,
                form_values = EXCLUDED.form_values,
                updated_by  = EXCLUDED.updated_by,
                updated_at  = now()
            """;

        var order = 0;
        foreach (var form in forms)
        {
            await using var cmd = new NpgsqlCommand(sql, connection, transaction);
            cmd.Parameters.AddWithValue("instance_id", instanceId);
            cmd.Parameters.AddWithValue("form_id", form.FormId.Trim());
            cmd.Parameters.AddWithValue("workflow_id", workflowId);
            cmd.Parameters.AddWithValue("filled", form.Filled);
            cmd.Parameters.Add(new NpgsqlParameter("form_values", NpgsqlDbType.Text)
            {
                Value = string.IsNullOrWhiteSpace(form.ValuesJson) ? "{}" : form.ValuesJson,
            });
            cmd.Parameters.AddWithValue("sort_order", order++);
            cmd.Parameters.AddWithValue("user_id", userId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<WorkflowInstanceFormRow>> ListAsync(Guid instanceId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT form_id, filled, form_values::text, sort_order, updated_at, updated_by
            FROM workflow.instance_forms
            WHERE instance_id = @instance_id
            ORDER BY sort_order, created_at
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("instance_id", instanceId);

        var rows = new List<WorkflowInstanceFormRow>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            rows.Add(new WorkflowInstanceFormRow(
                reader.GetString(0),
                reader.GetBoolean(1),
                reader.GetString(2),
                reader.GetInt32(3),
                reader.GetFieldValue<DateTimeOffset>(4),
                reader.IsDBNull(5) ? null : reader.GetGuid(5)));
        }

        return rows;
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await EnsureTableAsync(connection, cancellationToken);
        return connection;
    }

    private static async Task EnsureTableAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var cacheKey = connection.ConnectionString;
        if (TableEnsured.ContainsKey(cacheKey))
            return;

        // Same DDL as scripts/postgres/Create_WorkflowInstanceForms.sql. Idempotent.
        const string sql = """
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE IF NOT EXISTS workflow.instance_forms (
                instance_id  uuid        NOT NULL,
                form_id      text        NOT NULL,
                workflow_id  uuid        NOT NULL,
                filled       boolean     NOT NULL DEFAULT false,
                form_values  jsonb       NOT NULL DEFAULT '{}'::jsonb,
                sort_order   integer     NOT NULL DEFAULT 0,
                created_by   uuid        NULL,
                updated_by   uuid        NULL,
                created_at   timestamptz NOT NULL DEFAULT now(),
                updated_at   timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (instance_id, form_id)
            );
            CREATE INDEX IF NOT EXISTS ix_instance_forms_workflow
                ON workflow.instance_forms (workflow_id);
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        TableEnsured.TryAdd(cacheKey, 0);
    }
}
