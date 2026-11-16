using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Reads the stages a user was involved in (assigned, group member, actioned or raised) on a request from <c>workflow.transaction_*</c>.</summary>
public sealed class WorkflowStageActorService : IWorkflowStageActorService
{
    private readonly ITenantContext _tenantContext;

    public WorkflowStageActorService(ITenantContext tenantContext)
    {
        _tenantContext = tenantContext;
    }

    public async Task<IReadOnlyList<string>> ListInvolvedActivityIdsAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString) || userId == Guid.Empty)
            return Array.Empty<string>();

        var table = $"transaction_{workflowId.ToString("N")[..8]}";
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        await using (var exists = new NpgsqlCommand(
            "SELECT to_regclass(@Table) IS NOT NULL;", connection))
        {
            exists.Parameters.AddWithValue("@Table", $"workflow.{table}");
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return Array.Empty<string>();
        }

        // Everyone involved in a stage the request went through: who it was assigned to (user,
        // group member or one of several users), who actioned it, and who raised it (start row).
        // Rows from earlier runs of a re-initiated request count too.
        var sql = $"""
            SELECT DISTINCT TRIM(tx.activity_id)
            FROM workflow.{table} tx
            WHERE tx.is_deleted = false
              AND LOWER(tx.workflow_instance_id::text) = @InstanceId
              AND UPPER(TRIM(COALESCE(tx.stage_type, ''))) <> 'END'
              AND COALESCE(TRIM(tx.activity_id), '') <> ''
              AND (
                  LOWER(tx.activity_user_id::text) = @UserId
                  OR (tx.action_status = 1 AND LOWER(tx.modified_by::text) = @UserId)
                  OR (UPPER(TRIM(COALESCE(tx.stage_type, ''))) = 'START' AND LOWER(tx.created_by::text) = @UserId)
                  OR (tx.user_ids IS NOT NULL AND position(@UserId in LOWER(tx.user_ids)) > 0)
                  OR (
                      tx.activity_group_id IS NOT NULL
                      AND EXISTS (
                          SELECT 1
                          FROM workflow."groupUser" gu
                          WHERE gu."GroupId" = tx.activity_group_id
                            AND LOWER(gu."UserId"::text) = @UserId
                            AND gu."IsDeleted" = false
                      )
                  )
              );
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId.ToString("D"));
        cmd.Parameters.AddWithValue("@UserId", userId.ToString("D"));

        var activityIds = new List<string>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!reader.IsDBNull(0))
                activityIds.Add(reader.GetString(0));
        }

        return activityIds;
    }
}
