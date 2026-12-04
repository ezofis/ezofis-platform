using Npgsql;
using SaaSApp.Api.Services.OAuth;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The SQL of <see cref="PostgresOAuthStore"/> and <c>CreateMcpOAuthCatalog.sql</c> against a real database. Runs only
/// when <c>AB_TEST_PG</c> holds an admin connection string; the test gets its own scratch database.
/// </summary>
public class McpOAuthStorePostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    [Fact]
    public async Task Codes_are_single_use_tokens_rotate_once_and_revoked_grants_disappear()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var name = "ab_oauth_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync($"CREATE DATABASE \"{name}\"");
        try
        {
            var store = new PostgresOAuthStore(new NpgsqlConnectionStringBuilder(Admin) { Database = name }.ConnectionString);
            var tenant = Guid.NewGuid();
            var now = DateTime.UtcNow;

            await store.AddClientAsync(new OAuthClient("c1", "App", ["https://app.example.com/cb"], now), default);
            Assert.Equal("https://app.example.com/cb", Assert.Single((await store.GetClientAsync("c1", default))!.RedirectUris));
            Assert.Null(await store.GetClientAsync("nope", default));

            await store.AddCodeAsync(new OAuthCode("h1", "c1", tenant, "me@example.com", "mcp", "https://app.example.com/cb", "ch", "r", now.AddMinutes(2)), default);
            var first = Guid.NewGuid();
            Assert.Equal(tenant, (await store.TakeCodeAsync("h1", first, default)).Code!.TenantId);
            var again = await store.TakeCodeAsync("h1", Guid.NewGuid(), default);
            Assert.Null(again.Code);
            Assert.Equal(first, again.ReplayedGrantId);

            OAuthGrant Grant(Guid id) => new(id, "c1", "App", tenant, "me@example.com", "mcp", "r", now, now.AddDays(30), null, now.AddHours(1));
            await store.AddGrantAsync(Grant(first), "a1", "r1", default);
            Assert.Equal(first, (await store.FindByAccessHashAsync("a1", default))!.Id);
            Assert.True(await store.RotateAsync(first, "r1", "a2", now.AddHours(1), "r2", default));
            Assert.False(await store.RotateAsync(first, "r1", "a3", now.AddHours(1), "r3", default));
            Assert.Null(await store.FindByAccessHashAsync("a1", default));
            Assert.Equal(first, await store.FindByUsedRefreshHashAsync("r1", default));
            await store.TouchAsync(first, default);

            // A new consent for the same app replaces the old connection.
            var second = Guid.NewGuid();
            await store.AddGrantAsync(Grant(second), "b1", "s1", default);
            Assert.Equal(second, Assert.Single(await store.ListAsync(tenant, "ME@example.com", default)).Id);
            Assert.Empty(await store.ListAsync(Guid.NewGuid(), null, default));

            Assert.True(await store.RevokeAsync(second, "person", default));
            Assert.False(await store.RevokeAsync(second, "person", default));
            Assert.Null(await store.FindByRefreshHashAsync("s1", default));
            Assert.Empty(await store.ListAsync(tenant, null, default));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync($"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }

    private static async Task ExecAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(Admin);
        await connection.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync();
    }
}
