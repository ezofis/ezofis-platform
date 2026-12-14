using Npgsql;
using SaaSApp.Api.Services;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Work that visits every tenant database must not leave a pooled connection per tenant behind: just after a deploy that
/// filled the nonprod server (Postgres 53300, 14 Dec). The database test runs only when <c>AB_TEST_PG</c> holds an admin
/// connection string.
/// </summary>
public class TenantWalkConnectionTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    [Fact]
    public void Without_pooling_keeps_the_server_database_and_login()
    {
        var pooled = TenantConnectionPool.Apply(
            "Host=db.example.com;Port=5432;Database=ezofis_Tenant_00000000;Username=someone;Password=not-a-real-secret;SSL Mode=Require");

        var builder = new NpgsqlConnectionStringBuilder(TenantConnectionPool.WithoutPooling(pooled));

        Assert.False(builder.Pooling);
        Assert.Equal(("db.example.com", 5432, "ezofis_Tenant_00000000"), (builder.Host, builder.Port, builder.Database));
        Assert.Equal(("someone", "not-a-real-secret", SslMode.Require), (builder.Username, builder.Password, builder.SslMode));
    }

    [Fact]
    public async Task Reading_usernames_leaves_no_connection_open()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var name = "ab_walk_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(Admin, $"CREATE DATABASE \"{name}\"");
        try
        {
            var conn = new NpgsqlConnectionStringBuilder(Admin) { Database = name, Pooling = false }.ConnectionString;
            var tenant = Guid.NewGuid();
            await ExecAsync(conn, $"""
                CREATE SCHEMA users;
                CREATE TABLE users."Users" ("Id" uuid, "TenantId" uuid, "Email" text, "LoginName" text, "IsDeleted" boolean);
                INSERT INTO users."Users" VALUES (gen_random_uuid(), '{tenant}', 'ana@example.test', 'ana', false);
                """);

            var users = await UserTenantLoginNameBackfillService.ReadUsernamesAsync(
                new FixedResolver(TenantConnectionPool.Apply(new NpgsqlConnectionStringBuilder(conn) { Pooling = true }.ConnectionString)),
                tenant, default);

            Assert.Equal("ana", Assert.Single(users).LoginName);
            // The server takes a moment to drop a closed connection's process.
            var open = -1L;
            for (var i = 0; i < 20 && open != 0; i++)
            {
                await Task.Delay(100);
                open = await CountAsync(Admin, $"SELECT COUNT(*) FROM pg_stat_activity WHERE datname = '{name}'");
            }

            Assert.Equal(0L, open);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(Admin, $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }

    private sealed class FixedResolver(string connectionString) : ITenantConnectionStringResolver
    {
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>(connectionString);
    }

    private static async Task ExecAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<long> CountAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        return (long)(await cmd.ExecuteScalarAsync())!;
    }
}
