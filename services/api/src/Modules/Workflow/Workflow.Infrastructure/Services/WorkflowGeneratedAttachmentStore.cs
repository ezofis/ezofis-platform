using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Tenant table <c>workflow.workflow_generated_attachments</c>: one row per ticket attachment a workflow step generated
/// (quote PDFs, step PDFs). The attachments list marks these <c>isOriginal</c>, whatever the file is called.
/// Created on first use (same as <c>workflow.eml_attachment_extractions</c>); SQL: scripts/postgres/CreateWorkflowGeneratedAttachments.sql.
/// </summary>
public sealed class WorkflowGeneratedAttachmentStore : IWorkflowGeneratedAttachmentStore
{
    private const string EnsureSql = """
        CREATE TABLE IF NOT EXISTS workflow.workflow_generated_attachments (
            item_id uuid NOT NULL PRIMARY KEY,
            workflow_id uuid NOT NULL,
            instance_id uuid NOT NULL,
            file_name varchar(500) NOT NULL,
            created_at_utc timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS ix_workflow_generated_attachments_instance
            ON workflow.workflow_generated_attachments (workflow_id, instance_id);
        """;

    private readonly ITenantConnectionProvider _connectionProvider;

    public WorkflowGeneratedAttachmentStore(ITenantConnectionProvider connectionProvider)
    {
        _connectionProvider = connectionProvider;
    }

    public async Task MarkGeneratedAsync(Guid workflowId, Guid instanceId, Guid itemId, string fileName, CancellationToken cancellationToken = default)
    {
        if (itemId == Guid.Empty || string.IsNullOrWhiteSpace(_connectionProvider.ConnectionString))
            return;

        await using var connection = new NpgsqlConnection(_connectionProvider.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        await using (var ensure = new NpgsqlCommand(EnsureSql, connection))
            await ensure.ExecuteNonQueryAsync(cancellationToken);

        const string sql = """
            INSERT INTO workflow.workflow_generated_attachments (item_id, workflow_id, instance_id, file_name)
            VALUES (@ItemId, @WorkflowId, @InstanceId, @FileName)
            ON CONFLICT (item_id) DO NOTHING;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        cmd.Parameters.AddWithValue("@FileName", fileName.Length > 500 ? fileName[..500] : fileName);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<IReadOnlySet<Guid>> ListGeneratedItemIdsAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default)
    {
        var ids = new HashSet<Guid>();
        if (string.IsNullOrWhiteSpace(_connectionProvider.ConnectionString))
            return ids;

        await using var connection = new NpgsqlConnection(_connectionProvider.ConnectionString);
        await connection.OpenAsync(cancellationToken);
        // to_regclass: a tenant that never generated a document has no table yet; reading must not create it.
        const string sql = """
            SELECT item_id FROM workflow.workflow_generated_attachments
            WHERE workflow_id = @WorkflowId AND instance_id = @InstanceId;
            """;
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('workflow.workflow_generated_attachments') IS NOT NULL;", connection))
        {
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return ids;
        }

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            ids.Add(reader.GetGuid(0));
        return ids;
    }
}
