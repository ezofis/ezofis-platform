using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Disconnect must not hold a tenant connection while asking the pool for a second one
/// (set <c>AGENT_TEST_PG</c> to a scratch PostgreSQL connection string).
/// </summary>
public sealed class ConnectorDisconnectPostgresTests
{
    private sealed class Tenant(string connectionString) : ITenantContext
    {
        public Guid? TenantId => Guid.Empty;
        public string? ConnectionString => connectionString;
    }

    [PostgresFact]
    public async Task Disconnect_needs_only_one_pooled_connection()
    {
        var admin = Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;
        var name = $"disconnect_{Guid.NewGuid():N}";
        await Exec(admin, $"CREATE DATABASE {name}");
        var database = new NpgsqlConnectionStringBuilder(admin) { Database = name, Pooling = false }.ConnectionString;
        var oneConnection = new NpgsqlConnectionStringBuilder(admin)
            { Database = name, Pooling = true, MaxPoolSize = 1, Timeout = 3 }.ConnectionString;
        try
        {
            var id = Guid.NewGuid();
            await Exec(database, $"""
                CREATE SCHEMA dbo;
                CREATE TABLE dbo."connector" (
                    "Id" uuid PRIMARY KEY, "ProviderCode" text, "ConfigJson" text, "AccessToken" text, "RefreshToken" text,
                    "TokenExpiresAtUtc" timestamptz, "ExternalAccountEmail" text, "ExternalAccountId" text,
                    "OAuthStatus" text, "ModifiedAtUtc" timestamptz, "IsDeleted" boolean NOT NULL DEFAULT false);
                INSERT INTO dbo."connector" ("Id", "ProviderCode", "OAuthStatus") VALUES ('{id}', 'GMAIL', 'Connected');
                """);

            // Disconnect only touches the tenant database.
            var service = new ConnectorOAuthService(
                null!, null!, new Tenant(oneConnection), null!, null!, null!, null!,
                Microsoft.Extensions.Options.Options.Create(new ConnectorOAuthOptions()), null!, null!, null!);

            var status = await service.DisconnectAsync(id);

            Assert.Equal("Revoked", status!.OAuthStatus);
            Assert.False(status.IsConnected);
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
