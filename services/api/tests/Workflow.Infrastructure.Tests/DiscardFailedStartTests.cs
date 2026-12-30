using Npgsql;
using SaaSApp.Workflow.Infrastructure.Persistence;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>A request whose start fails must not stay behind as a pending one.</summary>
public sealed class DiscardFailedStartTests
{
    [PostgresFact]
    public async Task Removes_only_the_failed_request_and_skips_missing_tables()
    {
        var workflowId = Guid.NewGuid();
        var suffix = workflowId.ToString("N")[..8];
        var failed = Guid.NewGuid();
        var other = Guid.NewGuid();
        var instances = $"workflow.workflow_instances_{suffix}";
        var transactions = $"workflow.transaction_{suffix}";

        await using var connection = new NpgsqlConnection(Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!);
        await connection.OpenAsync();
        async Task<object?> Run(string sql)
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            return await cmd.ExecuteScalarAsync();
        }

        await Run($"""
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE {instances} (id uuid);
            CREATE TABLE {transactions} (workflow_instance_id uuid);
            INSERT INTO {instances} VALUES ('{failed}'), ('{other}');
            INSERT INTO {transactions} VALUES ('{failed}'), ('{other}');
            """);
        try
        {
            await WorkflowInstanceStore.DiscardRowsAsync(connection, workflowId, failed, default);

            Assert.Equal(other, await Run($"SELECT string_agg(id::text, ',')::uuid FROM {instances};"));
            Assert.Equal(other, await Run($"SELECT string_agg(workflow_instance_id::text, ',')::uuid FROM {transactions};"));
        }
        finally
        {
            await Run($"DROP TABLE IF EXISTS {instances}, {transactions};");
        }
    }
}
