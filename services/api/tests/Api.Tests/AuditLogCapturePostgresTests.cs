using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Audit &amp; Logs PR 2: capture (row-change triggers, batched writes, audit.Record) and the log shipping worker.
/// The Postgres tests run only when <c>AB_TEST_PG</c> holds an admin connection string of a TEST server; they use
/// scratch databases and the three log roles (scripts/2026-12-14_audit_log_roles.sql).
/// </summary>
public class AuditLogCapturePostgresTests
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

    private static async Task<string> NewDatabaseAsync(string prefix)
    {
        var name = prefix + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{name}\"");
        return name;
    }

    private static async Task DropAsync(params string[] databases)
    {
        NpgsqlConnection.ClearAllPools();
        foreach (var db in databases)
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{db}\" WITH (FORCE)");
    }

    /// <summary>A tenant DB with a small users."Users" table, the outbox and the triggers.</summary>
    private static async Task<string> NewTenantDbAsync()
    {
        var name = await NewDatabaseAsync("ab_tenant_");
        await ExecAsync(On(name), """
            CREATE SCHEMA users;
            CREATE TABLE users."Users" (
                "Id" uuid PRIMARY KEY, "Email" text, "DisplayName" text, "Role" text,
                "PasswordHash" text, "UpdatedAtUtc" timestamptz, "Notes" text);
            """);
        var schema = new ActivityLogSchemaService();
        await schema.ApplyAuditOutboxSchemaAsync(On(name));
        await schema.ApplyAuditTriggersAsync(On(name));
        return name;
    }

    private static async Task<List<JsonObject>> OutboxAsync(string db)
    {
        await using var c = new NpgsqlConnection(On(db));
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand("""SELECT "Payload"::text FROM activitylog."AuditOutbox" ORDER BY "Seq" """, c);
        await using var r = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await r.ReadAsync())
            list.Add((JsonObject)JsonNode.Parse(r.GetString(0))!);
        return list;
    }

    // ---------- mapping (no database) ----------

    [Theory]
    [InlineData("User Management", "users")]
    [InlineData("Permission Changed", "access")]
    [InlineData("Security", "sign_in")]
    [InlineData("Workflow", "workflow")]
    [InlineData("Repository", "data")]
    [InlineData("Forms", "data")]
    [InlineData("Something else", "system")]
    public void Maps_old_event_log_categories(string old, string expected) =>
        Assert.Equal(expected, AuditOutbox.MapCategory(old));

    [Fact]
    public void Maps_results_and_actions()
    {
        Assert.Equal("success", AuditOutbox.MapResult(200));
        Assert.Equal("denied", AuditOutbox.MapResult(403));
        Assert.Equal("failed", AuditOutbox.MapResult(500));
        Assert.Equal("user_created", AuditOutbox.ToAction("User Created"));
        Assert.Equal("request", AuditOutbox.ToAction("  "));
    }

    [Fact]
    public void Api_event_payload_keeps_id_and_time()
    {
        var entry = new EventLogEntry(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "Asha", "asha@x.test",
            "Role updated: Admin", "Role Updated", "User Management", "Warning", "10.0.0.1", "PUT", "/api/roles/1", 200,
            "corr-1", new DateTime(2026, 12, 14, 10, 0, 0, DateTimeKind.Utc));
        var row = AuditOutbox.FromEventLog(entry);
        var p = JsonNode.Parse(row.PayloadJson)!.AsObject();
        Assert.Equal(entry.Id, row.Id);
        Assert.Equal("api", (string?)p["source"]);
        Assert.Equal("users", (string?)p["category"]);
        Assert.Equal("warning", (string?)p["severity"]);
        Assert.Equal("user", (string?)p["actor_type"]);
        Assert.Equal("corr-1", (string?)p["correlation_id"]);
        Assert.Equal(entry.CreatedAtUtc, row.CreatedAtUtc);
    }

    // ---------- row-change triggers ----------

    [Fact]
    public async Task Triggers_record_changed_fields_and_who_did_it()
    {
        if (Admin is null) return;
        var db = await NewTenantDbAsync();
        try
        {
            // Applying again adds no second trigger.
            await new ActivityLogSchemaService().ApplyAuditTriggersAsync(On(db));
            Assert.Equal(1L, await ScalarAsync(On(db), "SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_audit_row_change'"));

            var id = Guid.NewGuid();
            await using (var c = new NpgsqlConnection(On(db)))
            {
                await c.OpenAsync();
                await AuditSessionSql.ApplyAsync(c, new AuditSessionValues("u-1", "Asha", "asha@x.test", "corr-9"));
                await using var cmd = new NpgsqlCommand($"""
                    INSERT INTO users."Users" VALUES ('{id}', 'bo@x.test', 'Bo', 'Viewer', 'secret-hash', now(), NULL);
                    UPDATE users."Users" SET "UpdatedAtUtc" = now() + interval '1 minute' WHERE "Id" = '{id}';
                    UPDATE users."Users" SET "PasswordHash" = 'other-hash' WHERE "Id" = '{id}';
                    UPDATE users."Users" SET "Role" = 'Admin' WHERE "Id" = '{id}';
                    UPDATE users."Users" SET "Notes" = repeat('x', 2000) WHERE "Id" = '{id}';
                    """, c);
                await cmd.ExecuteNonQueryAsync();
            }

            var rows = await OutboxAsync(db);
            // Insert, role change and the large note; the timestamp-only and password-only updates are not recorded.
            Assert.Equal(3, rows.Count);
            Assert.All(rows, r =>
            {
                Assert.Equal("user", (string?)r["actor_type"]);
                Assert.Equal("u-1", (string?)r["actor_id"]);
                Assert.Equal("corr-9", (string?)r["correlation_id"]);
                Assert.DoesNotContain("hash", r.ToJsonString());
            });
            Assert.Equal("user.created", (string?)rows[0]["action"]);
            var roleChange = rows[1]["changes"]!.AsArray().Single()!.AsObject();
            Assert.Equal("Role", (string?)roleChange["field"]);
            Assert.Equal("Viewer", (string?)roleChange["old"]);
            Assert.Equal("Admin", (string?)roleChange["new"]);
            Assert.True((bool?)rows[2]["changes"]!.AsArray().Single()!["large"]);
        }
        finally
        {
            await DropAsync(db);
        }
    }

    [Fact]
    public async Task Triggers_skip_bulk_copies_and_record_system_without_a_person()
    {
        if (Admin is null) return;
        var db = await NewTenantDbAsync();
        try
        {
            await using (var c = new NpgsqlConnection(On(db)))
            {
                await c.OpenAsync();
                await AuditSessionSql.AuditOffAsync(c);
                await using var cmd = new NpgsqlCommand($"""INSERT INTO users."Users" ("Id", "Email") VALUES ('{Guid.NewGuid()}', 'copy@x.test')""", c);
                await cmd.ExecuteNonQueryAsync();
            }
            Assert.Empty(await OutboxAsync(db));

            await ExecAsync(On(db), $"""INSERT INTO users."Users" ("Id", "Email") VALUES ('{Guid.NewGuid()}', 'job@x.test')""");
            var row = Assert.Single(await OutboxAsync(db));
            Assert.Equal("system", (string?)row["actor_type"]);
            Assert.Null(row["actor_id"]);
        }
        finally
        {
            await DropAsync(db);
        }
    }

    [Fact]
    public async Task Session_settings_do_not_survive_return_to_the_pool()
    {
        if (Admin is null) return;
        var pooled = new NpgsqlConnectionStringBuilder(On("postgres")) { Pooling = true, MaxPoolSize = 1, ApplicationName = "ab-audit-reset" }.ConnectionString;
        await using (var c = new NpgsqlConnection(pooled))
        {
            await c.OpenAsync();
            await AuditSessionSql.ApplyAsync(c, new AuditSessionValues("u-1", "Asha", null, null));
        }
        await using (var c = new NpgsqlConnection(pooled))
        {
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand("SELECT coalesce(current_setting('ezofis.user_id', true), '')", c);
            Assert.Equal(string.Empty, await cmd.ExecuteScalarAsync());
        }
    }

    // ---------- batched writer ----------

    [Fact]
    public async Task Writer_saves_event_log_and_outbox_rows_in_one_batch_and_makes_missing_tables()
    {
        if (Admin is null) return;
        var db = await NewDatabaseAsync("ab_writer_");
        try
        {
            var services = new ServiceCollection()
                .AddScoped<IActivityLogSchemaService, ActivityLogSchemaService>()
                .BuildServiceProvider();
            var queue = new AuditWriteQueue();
            var writer = new EventLogWriter(queue);
            var service = new AuditWriteService(queue, services.GetRequiredService<IServiceScopeFactory>(), NullLogger<AuditWriteService>.Instance);

            for (var i = 0; i < 3; i++)
            {
                var n = i;
                writer.Enqueue(On(db), _ => Task.FromResult<EventLogEntry?>(new EventLogEntry(
                    Guid.NewGuid(), Guid.NewGuid(), null, "Asha", "asha@x.test", $"Workflow saved {n}", "Workflow Updated",
                    "Workflow", "Info", null, "PUT", "/api/workflows/1", 200, null, DateTime.UtcNow)), alsoToAuditOutbox: true);
            }
            writer.Enqueue(On(db), _ => Task.FromResult<EventLogEntry?>(null), alsoToAuditOutbox: true); // skipped route
            queue.Enqueue(new AuditWorkItem(On(db), null, false,
                AuditOutbox.FromRecord(new AuditRecord("agent", "ap.invoice_sent_for_review", "Invoice INV-1 sent for review", "review"),
                    new AuditActor("agent", Name: "AP Agent"))));

            Assert.Equal(5, await service.DrainOnceAsync(CancellationToken.None));
            Assert.Equal(3L, await ScalarAsync(On(db), """SELECT count(*) FROM activitylog."EventLogs" """));
            Assert.Equal(4L, await ScalarAsync(On(db), """SELECT count(*) FROM activitylog."AuditOutbox" """));
            Assert.Equal(1L, await ScalarAsync(On(db), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "Payload"->>'source' = 'record' AND "Payload"->>'result' = 'review'"""));
            // The log worker is told this tenant DB has new rows (once), whatever the connection's other options.
            Assert.Equal([AuditWriteQueue.DatabaseKey(On(db) + ";Maximum Pool Size=3")], queue.TakeOutboxWritten());
            Assert.Empty(queue.TakeOutboxWritten());
        }
        finally
        {
            await DropAsync(db);
        }
    }

    // ---------- log shipping ----------

    private static async Task<(string Tenant, string Log, LogShipTarget Target)> ShipSetupAsync()
    {
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var tenant = await NewTenantDbAsync();
        var log = "log_test_" + Guid.NewGuid().ToString("N")[..12];
        var stored = await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), log, CancellationToken.None);
        return (tenant, log, new LogShipTarget(Guid.NewGuid(), "live", On(tenant), stored));
    }

    private static LogShipper Shipper() => new(
        new AuditLogDatabaseOptions { Enabled = true, WriterUsername = "ezofis_log_writer", WriterPassword = "CHANGE_ME_writer" },
        NullLogger.Instance);

    private static Task AddOutboxAsync(string tenant, string kind, string payload) =>
        ExecAsync(On(tenant), $"""INSERT INTO activitylog."AuditOutbox" ("Kind", "Payload") VALUES ('{kind}', '{payload}'::jsonb)""");

    [Fact]
    public async Task Ships_events_runs_and_steps_once_even_when_retried()
    {
        if (Admin is null) return;
        var (tenant, log, target) = await ShipSetupAsync();
        try
        {
            var run = Guid.NewGuid();
            var started = DateTime.UtcNow.AddMinutes(-2).ToString("o");
            await AddOutboxAsync(tenant, "event", """{"source":"api","category":"users","action":"user_created","title":"User created: Bo","actor_type":"user","actor_name":"Asha"}""");
            await AddOutboxAsync(tenant, "event", $$"""{"source":"agent","category":"agent","action":"ap.invoice_matched","title":"Invoice matched","agent":"AP Agent","run_id":"{{run}}"}""");
            await AddOutboxAsync(tenant, "run_start", $$"""{"run_id":"{{run}}","started_at":"{{started}}","agent":"AP Agent","subject_type":"invoice","subject_id":"INV-1"}""");
            await AddOutboxAsync(tenant, "step", $$"""{"run_id":"{{run}}","agent":"AP Agent","seq":1,"name":"Read invoice","status":"done"}""");
            await AddOutboxAsync(tenant, "step", $$"""{"run_id":"{{run}}","agent":"AP Agent","seq":2}"""); // no name: skipped
            await AddOutboxAsync(tenant, "run_end", $$"""{"run_id":"{{run}}","started_at":"{{started}}","agent":"AP Agent","outcome":"review","outcome_reason":"Price 3.3% above PO","duration_ms":1200,"credits":2}""");
            // A run_end whose start never arrived still makes a complete run.
            var lone = Guid.NewGuid();
            await AddOutboxAsync(tenant, "run_end", $$"""{"run_id":"{{lone}}","started_at":"{{started}}","agent":"Report Agent","agent_kind":"builder","outcome":"finished","duration_ms":300}""");

            var shipper = Shipper();
            var result = await shipper.ShipAsync(target, CancellationToken.None);
            Assert.Equal(7, result.Taken);
            Assert.Equal(1, result.Skipped);
            Assert.Equal(2, result.RunsFinished);

            async Task AssertLogAsync()
            {
                Assert.Equal(2L, await ScalarAsync(On(log), "SELECT count(*) FROM audit.events"));
                Assert.Equal(2L, await ScalarAsync(On(log), "SELECT count(*) FROM audit.agent_runs WHERE finished_at IS NOT NULL"));
                Assert.Equal("review", await ScalarAsync(On(log), $"SELECT outcome::text FROM audit.agent_runs WHERE run_id = '{run}'"));
                Assert.Equal(1L, await ScalarAsync(On(log), "SELECT count(*) FROM audit.agent_run_steps"));
                Assert.Equal(2L, await ScalarAsync(On(log), "SELECT sum(events) FROM audit.totals"));
                Assert.Equal(2L, await ScalarAsync(On(log), "SELECT sum(agent_runs) FROM audit.totals"));
                Assert.Equal(1L, await ScalarAsync(On(log), "SELECT sum(sent_for_review) FROM audit.totals WHERE agent = 'AP Agent'"));
                Assert.Equal(1500L, await ScalarAsync(On(log), "SELECT sum(total_ms)::bigint FROM audit.totals"));
            }

            await AssertLogAsync();
            Assert.Equal(0L, await ScalarAsync(On(tenant), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL"""));
            // The incomplete step is done with, but says why it was not copied.
            Assert.Equal(1L, await ScalarAsync(On(tenant), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "LastError" = 'Incomplete: not copied'"""));

            // The tenant DB lost the "shipped" mark (e.g. a crash after the log DB committed): copying again changes nothing.
            await ExecAsync(On(tenant), """UPDATE activitylog."AuditOutbox" SET "ShippedAtUtc" = NULL""");
            await shipper.ShipAsync(target, CancellationToken.None);
            await AssertLogAsync();
            Assert.Equal("app", await ScalarAsync(On(log), "SELECT DISTINCT environment::text FROM audit.events"));
            // Not pooled: the writer's connection to the log DB is closed once the copy is done.
            Assert.Equal(0L, await ScalarAsync(On("postgres"),
                $"SELECT count(*) FROM pg_stat_activity WHERE datname = '{log}' AND usename = 'ezofis_log_writer'"));
        }
        finally
        {
            await DropAsync(tenant, log);
        }
    }

    [Fact]
    public async Task Adds_a_missing_month_partition_and_retries()
    {
        if (Admin is null) return;
        var (tenant, log, target) = await ShipSetupAsync();
        try
        {
            var month = DateTime.UtcNow.ToString("yyyy_MM");
            await ExecAsync(On(log), $"SET ROLE ezofis_log_owner; DROP TABLE audit.events_app_{month};");
            await AddOutboxAsync(tenant, "event", """{"category":"users","action":"user.updated","title":"User updated"}""");

            var result = await Shipper().ShipAsync(target, CancellationToken.None);

            Assert.Equal(1, result.Events);
            Assert.NotNull(await ScalarAsync(On(log), $"SELECT to_regclass('audit.events_app_{month}')::text"));
        }
        finally
        {
            await DropAsync(tenant, log);
        }
    }

    [Fact]
    public async Task Failed_copy_keeps_rows_and_counts_the_attempt()
    {
        if (Admin is null) return;
        var tenant = await NewTenantDbAsync();
        try
        {
            await AddOutboxAsync(tenant, "event", """{"title":"x"}""");
            var missing = new NpgsqlConnectionStringBuilder(On("postgres")) { Database = "log_does_not_exist_" + Guid.NewGuid().ToString("N")[..8] };
            missing.Remove("Username");
            missing.Remove("Password");
            var target = new LogShipTarget(Guid.NewGuid(), "sandbox", On(tenant), missing.ConnectionString);

            await Assert.ThrowsAnyAsync<Exception>(() =>
                new LogShipper(new AuditLogDatabaseOptions { Enabled = true }, NullLogger.Instance).ShipAsync(target, CancellationToken.None));

            Assert.Equal(1, await ScalarAsync(On(tenant), """SELECT "Attempts" FROM activitylog."AuditOutbox" """));
            Assert.NotNull(await ScalarAsync(On(tenant), """SELECT "LastError" FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL"""));
        }
        finally
        {
            await DropAsync(tenant);
        }
    }

    [Fact]
    public async Task Copies_hourly_totals_to_the_catalog()
    {
        if (Admin is null) return;
        var (tenant, log, target) = await ShipSetupAsync();
        var catalog = await NewDatabaseAsync("ab_catalog_");
        try
        {
            await ExecAsync(On(catalog), """
                CREATE SCHEMA catalog;
                CREATE TABLE catalog."Tenants" ("Id" uuid PRIMARY KEY, "ConnectionString" text NOT NULL,
                    "Environment" varchar(16) NOT NULL DEFAULT 'live', "IsActive" boolean NOT NULL DEFAULT true);
                """);
            await ExecAsync(On(catalog), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_catalog_audit_log_database.sql")));
            await AddOutboxAsync(tenant, "event", """{"title":"a"}""");
            await AddOutboxAsync(tenant, "event", """{"title":"b"}""");
            var shipper = Shipper();
            await shipper.ShipAsync(target, CancellationToken.None);

            Assert.Equal(1, await shipper.SyncCatalogTotalsAsync(target, On(catalog), DateTime.UtcNow.AddHours(-1), CancellationToken.None));
            // Repeating it writes the same values again.
            await shipper.SyncCatalogTotalsAsync(target, On(catalog), DateTime.UtcNow.AddHours(-1), CancellationToken.None);
            Assert.Equal(2, await ScalarAsync(On(catalog), $"""SELECT "Events" FROM catalog."TenantLogHourlyTotals" WHERE "TenantId" = '{target.TenantId}' AND "Environment" = 'live'"""));
        }
        finally
        {
            await DropAsync(tenant, log, catalog);
        }
    }
}
