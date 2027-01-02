using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Delegation calls must not hold a tenant connection while asking the pool for a second one
/// (set <c>AGENT_TEST_PG</c> to a scratch PostgreSQL connection string).
/// </summary>
public sealed class WorkflowDelegationPoolPostgresTests
{
    private sealed class Tenant(string connectionString) : ITenantContext
    {
        public Guid? TenantId => Guid.Empty;
        public string? ConnectionString => connectionString;
    }

    [PostgresFact]
    public async Task Create_update_and_end_need_only_one_pooled_connection()
    {
        var admin = Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;
        var name = $"delegation_{Guid.NewGuid():N}";
        await Exec(admin, $"CREATE DATABASE {name}");
        var oneConnection = new NpgsqlConnectionStringBuilder(admin)
            { Database = name, Pooling = true, MaxPoolSize = 1, Timeout = 3 }.ConnectionString;
        try
        {
            await Exec(oneConnection, "CREATE SCHEMA workflow");
            var service = new WorkflowDelegationService(new Tenant(oneConnection));
            var tenantId = Guid.NewGuid();
            var userId = Guid.NewGuid();
            var request = new WorkflowDelegationUpsertDto(
                userId, [], null, null, IsDraft: true,
                WorkflowDelegationPeriodEnd.KeepWithDelegate, new WorkflowDelegationActionsDto());

            var created = await service.CreateAsync(tenantId, userId, request);
            Assert.NotNull(await service.UpdateAsync(tenantId, created.Id, userId, request));
            Assert.NotNull(await service.EndNowAsync(tenantId, created.Id));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await Exec(admin, $"DROP DATABASE IF EXISTS {name} WITH (FORCE)");
        }
    }

    private static async Task Exec(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
