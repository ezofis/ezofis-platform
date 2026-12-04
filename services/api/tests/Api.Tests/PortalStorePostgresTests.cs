using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Api.Services.Portals;

namespace SaaSApp.Api.Tests;

/// <summary>
/// <c>CreatePortals.sql</c>, the one-time copy of the old portal JSON and the write-back for rollback, against a real
/// database. Runs only when <c>AB_TEST_PG</c> holds an admin connection string; each test gets its own scratch database.
/// </summary>
public class PortalStorePostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    [Fact]
    public async Task Copies_once_keeps_a_backup_and_writes_published_portals_back()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var name = "ab_portals_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(Admin!, $"CREATE DATABASE \"{name}\"");
        var conn = new NpgsqlConnectionStringBuilder(Admin!) { Database = name }.ConnectionString;
        try
        {
            await ExecAsync(conn, PortalStore.LoadScript());
            await ExecAsync(conn, PortalStore.LoadScript()); // safe to re-run

            var tenant = Guid.NewGuid();
            var (alice, bob) = (Guid.NewGuid(), Guid.NewGuid());
            const string blob = """[{"id":1,"name":"RFQ","custom":"kept"},{"id":2,"name":"RFQ"},{"id":3,"isDeleted":true}]""";
            await SaveBlobAsync(conn, tenant, alice, blob);
            await SaveBlobAsync(conn, tenant, bob, """[{"id":1,"name":"RFQ"}]""");

            var store = new PortalStore(conn, NullLogger<PortalStore>.Instance);
            await Task.WhenAll(store.EnsureMigratedAsync(tenant, false, default), store.EnsureMigratedAsync(tenant, false, default));

            var rows = await store.ListAsync(tenant, null, default);
            Assert.Equal(3, rows.Count);
            Assert.All(rows, r => Assert.True(r.IsPublished));
            Assert.Equal(["rfq", "rfq-2", "rfq-3"], rows.Select(r => r.Slug).Order());
            Assert.Contains("kept", rows.Single(r => r.OwnerUserId == alice && r.Number == 1).Record);
            Assert.Equal(blob, await ScalarAsync(conn, $"SELECT portal_json FROM portal.legacy_backup WHERE user_id = '{alice}'"));
            // The copy itself leaves the old blob as it was.
            Assert.Equal(blob, await BlobAsync(conn, alice));
            Assert.Empty(await store.ListAsync(Guid.NewGuid(), null, default));

            // A draft is not written back; a published portal is; a deleted number is not used again.
            var draft = await store.InsertAsync(new PortalRow(Guid.NewGuid(), tenant, alice, 0, "new", PortalRow.Draft, "", "[]", 1),
                n => $$"""{"id":{{n}},"name":"New"}""", default);
            Assert.Equal(3, draft.Number);
            Assert.DoesNotContain("\"New\"", await BlobAsync(conn, alice));
            Assert.True(await store.UpdateAsync(draft with { State = PortalRow.Published }, false, default));
            Assert.False(await store.UpdateAsync(draft, false, default)); // old version
            Assert.Contains("\"New\"", await BlobAsync(conn, alice));
            Assert.True(await store.UpdateAsync(draft with { Version = 2 }, delete: true, default));
            Assert.DoesNotContain("\"New\"", await BlobAsync(conn, alice));
            Assert.Null(await store.GetAsync(tenant, draft.PortalId, default));
            var next = await store.InsertAsync(new PortalRow(Guid.NewGuid(), tenant, alice, 0, "new", PortalRow.Draft, "", "[]", 1), n => "{}", default);
            Assert.Equal(4, next.Number);

            var taken = await Assert.ThrowsAsync<PortalException>(() => store.InsertAsync(
                new PortalRow(Guid.NewGuid(), tenant, bob, 0, "RFQ", PortalRow.Draft, "", "[]", 1), n => "{}", default));
            Assert.Equal("slug_taken", taken.Code);

            // An organization with nothing saved is not marked by a read, and is by a write.
            var empty = Guid.NewGuid();
            await store.EnsureMigratedAsync(empty, false, default);
            Assert.Null(await ScalarAsync(conn, $"SELECT 1::text FROM portal.migrations WHERE tenant_id = '{empty}'"));
            await store.EnsureMigratedAsync(empty, true, default);
            Assert.Equal("1", await ScalarAsync(conn, $"SELECT 1::text FROM portal.migrations WHERE tenant_id = '{empty}'"));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(Admin!, $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }

    private static Task SaveBlobAsync(string conn, Guid tenant, Guid user, string json) => ExecAsync(conn,
        $"""
         INSERT INTO catalog."PortalJsonSnapshots" ("Id", "Token", "TenantId", "UserId", "PortalJson")
         VALUES ('{Guid.NewGuid()}', '{Guid.NewGuid():N}', '{tenant}', '{user}', '{json}')
         """);

    private static Task<string?> BlobAsync(string conn, Guid user) =>
        ScalarAsync(conn, $"""SELECT "PortalJson" FROM catalog."PortalJsonSnapshots" WHERE "UserId" = '{user}'""");

    private static async Task<string?> ScalarAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        return await cmd.ExecuteScalarAsync() as string;
    }

    private static async Task ExecAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }
}
