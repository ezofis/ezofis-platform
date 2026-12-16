using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Audit &amp; Logs PR 6: the old Event Log of the live period is copied to the log database once. Runs only when
/// <c>AB_TEST_PG</c> holds an admin connection string of a TEST server (see <see cref="AuditLogDatabasePostgresTests"/>).
/// </summary>
public class EventLogCopyPostgresTests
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

    private static async Task DropAsync(params string[] databases)
    {
        NpgsqlConnection.ClearAllPools();
        foreach (var d in databases)
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{d}\" WITH (FORCE)");
    }

    private static EventLogCopier Copier() =>
        new(null!, new ActivityLogSchemaService(), NullLogger<EventLogCopier>.Instance);

    [Fact]
    public async Task Copies_the_live_period_once_in_batches_and_the_worker_moves_it()
    {
        if (Admin is null) return;
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var tenant = "ab_copy_" + Guid.NewGuid().ToString("N")[..12];
        var log = "log_copy_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{tenant}\"");
        try
        {
            var stored = await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), log, CancellationToken.None);
            await new ActivityLogSchemaService().ApplyBaseSchemaAsync(On(tenant));
            var tenantId = Guid.NewGuid();
            var shipped = Guid.NewGuid();

            // 3 rows two months ago, 1 just now (already copied live: same id in the outbox and the log), 2 older than 12 months.
            await ExecAsync(On(tenant), $$"""
                INSERT INTO activitylog."EventLogs" ("Id", "TenantId", "UserEmail", "UserDisplayName", "EventTitle", "EventType",
                                                     "Category", "Severity", "StatusCode", "CreatedAtUtc")
                SELECT gen_random_uuid(), '{{tenantId}}', 'priya@acme.test', 'Priya', 'Role updated ' || g, 'RoleUpdated',
                       'User Management', 'info', 200, date_trunc('month', now()) - interval '2 months' + make_interval(days => g)
                FROM generate_series(1, 3) g;
                INSERT INTO activitylog."EventLogs" ("Id", "TenantId", "EventTitle", "EventType", "Category", "Severity", "CreatedAtUtc")
                SELECT gen_random_uuid(), '{{tenantId}}', 'Too old ' || g, 'X', 'Security', 'info', now() - interval '14 months'
                FROM generate_series(1, 2) g;
                INSERT INTO activitylog."EventLogs" ("Id", "TenantId", "EventTitle", "EventType", "Category", "Severity", "CreatedAtUtc")
                VALUES ('{{shipped}}', '{{tenantId}}', 'Signed in', 'SignIn', 'Authentication', 'info', now() - interval '1 minute');
                """);

            // The live writer already sent the newest row (same id) and the worker copied it to the log database.
            var shipper = new LogShipper(
                new AuditLogDatabaseOptions { Enabled = true, WriterUsername = "ezofis_log_writer", WriterPassword = "CHANGE_ME_writer" },
                NullLogger.Instance);
            var target = new LogShipTarget(tenantId, "live", On(tenant), stored);
            await new ActivityLogSchemaService().ApplyAuditOutboxSchemaAsync(On(tenant));
            await ExecAsync(On(tenant), $$"""
                INSERT INTO activitylog."AuditOutbox" ("Id", "Kind", "CreatedAtUtc", "Payload")
                SELECT "Id", 'event', "CreatedAtUtc",
                       jsonb_build_object('source', 'api', 'created_at', "CreatedAtUtc", 'category', 'sign_in',
                                          'action', 'sign_in', 'title', "EventTitle", 'actor_type', 'user')
                FROM activitylog."EventLogs" WHERE "Id" = '{{shipped}}';
                """);
            await shipper.ShipAsync(target, CancellationToken.None);
            Assert.Equal(1L, await ScalarAsync(On(log), "SELECT count(*) FROM audit.events"));

            var copier = Copier();
            var first = await copier.CopyTenantAsync(tenantId, "live", On(tenant), stored, CancellationToken.None, maxRows: 2);
            Assert.Equal(2, first.Copied);
            Assert.False(first.Finished);
            var second = await copier.CopyTenantAsync(tenantId, "live", On(tenant), stored, CancellationToken.None);
            Assert.True(second.Finished);
            Assert.Equal(1, second.Copied); // the newest row came after live copying began
            var third = await copier.CopyTenantAsync(tenantId, "live", On(tenant), stored, CancellationToken.None);
            Assert.Equal(0, third.Copied);
            Assert.True(third.Finished);

            Assert.Equal(3L, await ScalarAsync(On(tenant), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL"""));
            Assert.Equal(3L, await ScalarAsync(On(tenant), """SELECT "Copied" FROM activitylog."AuditEventLogCopy" """));
            Assert.Equal(0L, await ScalarAsync(On(tenant),
                """SELECT count(*) FROM activitylog."AuditOutbox" o WHERE NOT EXISTS (SELECT 1 FROM activitylog."EventLogs" e WHERE e."Id" = o."Id")"""));
            Assert.Equal("users", await ScalarAsync(On(tenant),
                """SELECT DISTINCT "Payload"->>'category' FROM activitylog."AuditOutbox" WHERE "Payload"->>'title' LIKE 'Role updated%'"""));

            // The older month exists in the log database, and the worker copies the rows into it.
            var month = DateTime.UtcNow.AddMonths(-2).ToString("yyyy_MM");
            Assert.Equal(true, await ScalarAsync(On(log), $"SELECT to_regclass('audit.events_app_{month}') IS NOT NULL"));
            // 3 old rows + the newest one, which is not doubled.
            await shipper.ShipAsync(target, CancellationToken.None);
            Assert.Equal(4L, await ScalarAsync(On(log), "SELECT count(*) FROM audit.events WHERE environment = 'app'"));
            Assert.Equal(0L, await ScalarAsync(On(tenant), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL"""));
        }
        finally
        {
            await DropAsync(tenant, log);
        }
    }

    [Fact]
    public void Tenant_connection_is_not_pooled()
    {
        var copy = new NpgsqlConnectionStringBuilder(EventLogCopier.TenantCopyConnection(
            "Host=db.example.com;Database=ezofis_Tenant_00000000;Username=someone;Password=not-a-real-secret"));

        Assert.False(copy.Pooling);
        Assert.False(copy.Enlist);
        Assert.Equal("ezofis_Tenant_00000000", copy.Database);
    }

    [Fact]
    public async Task Tenant_without_event_log_is_done_at_once()
    {
        if (Admin is null) return;
        var tenant = "ab_copy_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{tenant}\"");
        try
        {
            var result = await Copier().CopyTenantAsync(Guid.NewGuid(), "sandbox", On(tenant), On("postgres"), CancellationToken.None);
            Assert.True(result.Finished);
            Assert.Equal(0, result.Copied);
        }
        finally
        {
            await DropAsync(tenant);
        }
    }
}
