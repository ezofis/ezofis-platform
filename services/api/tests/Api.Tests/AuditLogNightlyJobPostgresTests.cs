using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;
using Parquet;
using Parquet.Schema;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Audit &amp; Logs PR 4: the nightly job (partitions ahead, Parquet archive of old App months, drop, totals roll-up).
/// The Postgres tests run only when <c>AB_TEST_PG</c> holds an admin connection string of a TEST server (see
/// <see cref="AuditLogDatabasePostgresTests"/>). Blob storage is replaced by a folder on disk.
/// </summary>
public class AuditLogNightlyJobPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private static string ScriptsDir([System.Runtime.CompilerServices.CallerFilePath] string file = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(file)!, "..", "..", "scripts"));

    private static string On(string database) => new NpgsqlConnectionStringBuilder(Admin!) { Database = database }.ConnectionString;

    private static async Task ExecAsync(string connectionString, string sql)
    {
        await using var c = new NpgsqlConnection(connectionString);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<object?> ScalarAsync(string connectionString, string sql)
    {
        await using var c = new NpgsqlConnection(connectionString);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        return await cmd.ExecuteScalarAsync();
    }

    private static async Task<bool> ExistsAsync(string database, string table) =>
        await ScalarAsync(On(database), $"SELECT to_regclass('audit.{table}') IS NOT NULL") is true;

    /// <summary>Archive store on disk. <c>BreakDownloads</c> returns a damaged file on read-back.</summary>
    private sealed class FolderArchive(string root, bool configured = true) : IAuditLogArchiveStore
    {
        public bool BreakDownloads { get; set; }
        public Dictionary<string, DateTimeOffset?> Locks { get; } = new();
        public bool IsConfigured => configured;
        private string Full(string path) => Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar));

        public Task<bool> ExistsAsync(string path, CancellationToken ct) => Task.FromResult(File.Exists(Full(path)));

        public Task UploadAsync(string path, string localFile, DateTimeOffset? lockUntil, CancellationToken ct)
        {
            if (File.Exists(Full(path)))
                throw new InvalidOperationException("archive files are never overwritten");
            Directory.CreateDirectory(Path.GetDirectoryName(Full(path))!);
            File.Copy(localFile, Full(path));
            Locks[path] = lockUntil;
            return Task.CompletedTask;
        }

        public Task DownloadAsync(string path, string localFile, CancellationToken ct)
        {
            if (BreakDownloads)
                File.WriteAllBytes(localFile, [1, 2, 3]);
            else
                File.Copy(Full(path), localFile, overwrite: true);
            return Task.CompletedTask;
        }

        public Task<(int Deleted, int Kept)> DeleteFolderAsync(string prefix, CancellationToken ct)
        {
            var dir = Full(prefix.TrimEnd('/'));
            var n = Directory.Exists(dir) ? Directory.GetFiles(dir, "*", SearchOption.AllDirectories).Length : 0;
            if (Directory.Exists(dir))
                Directory.Delete(dir, true);
            return Task.FromResult((n, 0));
        }
    }

    private static AuditLogNightlyJob Job(IAuditLogArchiveStore archive) =>
        new(null!, archive, Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions { Enabled = true }), NullLogger<AuditLogNightlyJob>.Instance);

    /// <summary>A log database with an old month (Jan 2024) of App and Sandbox events, App steps, and old hourly totals.</summary>
    private static async Task<string> CreateWithOldMonthAsync(int appEvents)
    {
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var name = "log_night_" + Guid.NewGuid().ToString("N")[..12];
        await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), name, CancellationToken.None);
        await ExecAsync(On(name), $"""
            SET ROLE ezofis_log_owner;
            CREATE TABLE audit.events_app_2024_01 PARTITION OF audit.events_app FOR VALUES FROM ('2024-01-01') TO ('2024-02-01');
            CREATE TABLE audit.events_sandbox_2024_01 PARTITION OF audit.events_sandbox FOR VALUES FROM ('2024-01-01') TO ('2024-02-01');
            CREATE TABLE audit.agent_run_steps_app_2024_01 PARTITION OF audit.agent_run_steps_app FOR VALUES FROM ('2024-01-01') TO ('2024-02-01');
            INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, actor_type, source, context)
            SELECT gen_random_uuid(), 'app', timestamptz '2024-01-10' + make_interval(mins => g), gen_random_uuid(), 'access',
                   'role.updated', 'Role updated ' || g, 'user', 'api', jsonb_build_object('n', g)
            FROM generate_series(1, {appEvents}) g;
            INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, actor_type, source)
            VALUES (gen_random_uuid(), 'sandbox', '2024-01-05', gen_random_uuid(), 'access', 'x', 'Sandbox row', 'user', 'api');
            INSERT INTO audit.agent_run_steps (step_id, environment, started_at, run_id, tenant_id, agent, seq, name, status)
            VALUES (gen_random_uuid(), 'app', '2024-01-07', gen_random_uuid(), gen_random_uuid(), 'AP Agent', 1, 'Read invoice', 'done');
            INSERT INTO audit.totals (grain, bucket, environment, tenant_id, agent, events)
            VALUES ('hour', date_trunc('day', now() - interval '200 days') + interval '1 hour', 'app', gen_random_uuid(), '', 3);
            """);
        return name;
    }

    private static async Task DropAsync(string database)
    {
        NpgsqlConnection.ClearAllPools();
        await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{database}\" WITH (FORCE)");
    }

    [Fact]
    public void Archive_path_is_database_table_environment_month() =>
        Assert.Equal("log_ezofis_acme/events/app/2024-01.parquet",
            AuditLogNightlyJob.ArchivePath("log_ezofis_acme", "events", "app", new DateOnly(2024, 1, 1)));

    [Fact]
    public async Task Archives_verifies_and_drops_old_months()
    {
        if (Admin is null) return;
        var name = await CreateWithOldMonthAsync(appEvents: 250);
        var root = Directory.CreateTempSubdirectory("audit-archive-test").FullName;
        try
        {
            var archive = new FolderArchive(root);
            var result = await Job(archive).RunForDatabaseAsync(On("postgres"), name, CancellationToken.None);

            Assert.Empty(result.Failed);
            Assert.Contains("events_app_2024_01", result.Archived);
            Assert.Contains("agent_run_steps_app_2024_01", result.Archived);
            Assert.DoesNotContain("events_sandbox_2024_01", result.Archived); // Sandbox: never archived
            Assert.Contains("events_sandbox_2024_01", result.Dropped);
            Assert.Contains("events_app_2024_01", result.Dropped);
            Assert.False(await ExistsAsync(name, "events_app_2024_01"));
            Assert.False(await ExistsAsync(name, "events_sandbox_2024_01"));

            // The file holds every row, with the original values, and is locked for 7 years after the month.
            var path = $"{name}/events/app/2024-01.parquet";
            Assert.Equal(new DateTimeOffset(2031, 2, 1, 0, 0, 0, TimeSpan.Zero), archive.Locks[path]);
            await using (var file = File.OpenRead(Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar))))
            await using (var reader = await ParquetReader.CreateAsync(file))
            {
                Assert.Equal(250L, Enumerable.Range(0, reader.RowGroupCount).Sum(i => { using var g = reader.OpenRowGroupReader(i); return g.RowCount; }));
                var titleField = reader.Schema.GetDataFields().Single(f => f.Name == "title");
                var detailsField = reader.Schema.GetDataFields().Single(f => f.Name == "context");
                Assert.Contains(reader.Schema.GetDataFields(), f => f.Name == "created_at" && f.ClrType == typeof(DateTime));
                using var group = reader.OpenRowGroupReader(0);
                var titles = new string[group.RowCount];
                await group.ReadAsync(titleField, titles.AsMemory());
                Assert.Contains("Role updated 17", titles);
                var details = new string[group.RowCount];
                await group.ReadAsync(detailsField, details.AsMemory());
                Assert.Contains("{\"n\": 17}", details);
            }

            // Manifest: verified, counts match, dropped.
            Assert.Equal(250L, await ScalarAsync(On(name),
                "SELECT file_rows FROM audit.archive_manifest WHERE partition_name = 'events_app_2024_01' AND verified_at IS NOT NULL AND dropped_at IS NOT NULL AND row_count = 250"));
            Assert.Equal(path, await ScalarAsync(On(name), "SELECT blob_path FROM audit.archive_manifest WHERE partition_name = 'events_app_2024_01'"));
            // Totals older than 90 days are now daily.
            Assert.Equal(0L, await ScalarAsync(On(name), "SELECT count(*) FROM audit.totals WHERE grain = 'hour'"));
            Assert.Equal(3L, await ScalarAsync(On(name), "SELECT sum(events)::bigint FROM audit.totals WHERE grain = 'day'"));

            // Second run: nothing left to do.
            var again = await Job(archive).RunForDatabaseAsync(On("postgres"), name, CancellationToken.None);
            Assert.Empty(again.Archived);
            Assert.Empty(again.Dropped);
            Assert.Empty(again.Failed);

            // Deleting the customer deletes its archive folder.
            Assert.True((await archive.DeleteFolderAsync(name + "/", CancellationToken.None)).Deleted >= 2);
        }
        finally
        {
            await DropAsync(name);
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task Keeps_app_months_when_archive_is_not_configured_or_does_not_verify()
    {
        if (Admin is null) return;
        var name = await CreateWithOldMonthAsync(appEvents: 5);
        var root = Directory.CreateTempSubdirectory("audit-archive-test").FullName;
        try
        {
            // No blob storage: App months stay, Sandbox months (no archive) still go.
            var none = await Job(new FolderArchive(root, configured: false)).RunForDatabaseAsync(On("postgres"), name, CancellationToken.None);
            Assert.Contains("events_app_2024_01", none.Failed);
            Assert.Contains("events_sandbox_2024_01", none.Dropped);
            Assert.True(await ExistsAsync(name, "events_app_2024_01"));

            // Read-back fails: not verified, kept.
            var broken = new FolderArchive(root) { BreakDownloads = true };
            var failed = await Job(broken).RunForDatabaseAsync(On("postgres"), name, CancellationToken.None);
            Assert.Contains("events_app_2024_01", failed.Failed);
            Assert.True(await ExistsAsync(name, "events_app_2024_01"));

            // Next night it works: the file left by the failed attempt is checked and used, not overwritten.
            broken.BreakDownloads = false;
            var ok = await Job(broken).RunForDatabaseAsync(On("postgres"), name, CancellationToken.None);
            Assert.Contains("events_app_2024_01", ok.Dropped);
            Assert.Empty(ok.Failed);
        }
        finally
        {
            await DropAsync(name);
            Directory.Delete(root, true);
        }
    }
}
