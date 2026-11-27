using Npgsql;
using SaaSApp.Api.Services.Files;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The SQL of <see cref="PostgresUploadSessionStore"/> and <c>CreateUploadSessions.sql</c> against a real database.
/// Runs only when <c>AB_TEST_PG</c> holds an admin connection string; each test gets its own scratch database.
/// </summary>
public class UploadSessionStorePostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private static async Task<(string Conn, Func<Task> Drop)> ScratchAsync()
    {
        var name = "ab_files_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(Admin!, $"CREATE DATABASE \"{name}\"");
        var conn = new NpgsqlConnectionStringBuilder(Admin!) { Database = name }.ConnectionString;
        return (conn, async () =>
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(Admin!, $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        });
    }

    private static async Task ExecAsync(string conn, string sql)
    {
        await using var c = new NpgsqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    private static UploadSession New(Guid user, string purpose, DateTime now, int chunk = 0) => new(
        Guid.NewGuid(), user, "alice@example.com", purpose, "a.pdf", "application/pdf", 10, new string('a', 64), UploadStates.Waiting, 0, null, chunk,
        "mcp-uploads/x", "via MCP (test)", null, null, null, null, now, now.AddHours(1), null, null, null);

    [Fact]
    public async Task The_store_moves_uploads_through_their_states()
    {
        if (string.IsNullOrWhiteSpace(Admin))
            return;
        var (conn, drop) = await ScratchAsync();
        try
        {
            var store = new PostgresUploadSessionStore();
            var tenant = Guid.NewGuid();
            await store.EnsureSchemaAsync(tenant, conn, default);
            await ExecAsync(conn, PostgresUploadSessionStore.LoadScript()); // safe to re-run

            var now = new DateTime(2026, 11, 27, 10, 0, 0, DateTimeKind.Utc);
            var user = Guid.NewGuid();
            var s = New(user, UploadPurposes.RequestStart, now);
            await store.InsertAsync(conn, s, default);
            var read = await store.GetAsync(conn, s.Id, default);
            Assert.Equal(s with { }, read! with { CreatedAtUtc = s.CreatedAtUtc, ExpiresAtUtc = s.ExpiresAtUtc });
            Assert.Equal(1, await store.CountOpenAsync(conn, user, now, default));

            Assert.True(await store.TryMoveAsync(conn, s.Id, [UploadStates.Waiting], UploadStates.Receiving, now, default));
            Assert.False(await store.TryMoveAsync(conn, s.Id, [UploadStates.Waiting], UploadStates.Receiving, now, default));
            Assert.False(await store.TryMoveAsync(conn, s.Id, [UploadStates.Receiving], UploadStates.Waiting, now.AddHours(2), default)); // expired
            Assert.True(await store.MarkReceivedAsync(conn, s.Id, 10, true, now, default));
            Assert.True(await store.TryMoveAsync(conn, s.Id, [UploadStates.Received], "finishing", now, default));
            Assert.True(await store.MarkFinishedAsync(conn, s.Id, """{"target":"staged"}""", now.AddHours(24), now, default));
            var finished = await store.GetAsync(conn, s.Id, default);
            Assert.Equal((UploadStates.Finished, 10L, (bool?)true), (finished!.State, finished.ReceivedBytes, finished.Sha256Ok));
            Assert.Contains("staged", finished.ResultJson);
            Assert.Equal(0, await store.CountOpenAsync(conn, user, now, default));

            Assert.True(await store.MarkUsedAsync(conn, s.Id, "request_start", now, default));
            Assert.False(await store.MarkUsedAsync(conn, s.Id, "request_start", now, default));

            var gone = New(user, UploadPurposes.Repository, now);
            await store.InsertAsync(conn, gone, default);
            await store.RejectAsync(conn, gone.Id, "too big", now, default);
            var cancelled = New(user, UploadPurposes.Repository, now);
            await store.InsertAsync(conn, cancelled, default);
            await store.CancelAsync(conn, cancelled.Id, now, default);
            var sweep = await store.ListSweepableAsync(conn, now, 10, default);
            Assert.Equal(new[] { cancelled.Id, gone.Id }.Order(), sweep.Select(x => x.Id).Order()); // the staged one waits
            foreach (var x in sweep)
                await store.MarkBytesRemovedAsync(conn, x.Id, now, default);
            Assert.Empty(await store.ListSweepableAsync(conn, now, 10, default));
            Assert.Single(await store.ListSweepableAsync(conn, now.AddDays(2), 10, default)); // staged one after its expiry

            await store.RecordDownloadAsync(conn, new DownloadLinkUse(Guid.NewGuid(), user, "document", "r/i", "a.pdf", "made via MCP", now), default);
            Assert.True(await store.DeleteOldAsync(conn, now.AddDays(1), default) >= 2);
            Assert.Null(await store.GetAsync(conn, gone.Id, default));
        }
        finally
        {
            await drop();
        }
    }
}
