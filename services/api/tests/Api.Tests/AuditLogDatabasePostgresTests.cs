using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Audit &amp; Logs PR 1: one log database per customer, shared by App and Sandbox.
/// The Postgres tests run only when <c>AB_TEST_PG</c> holds an admin connection string of a TEST server: they run
/// scripts/2026-12-14_audit_log_roles.sql there (creates the three log roles once) and use scratch databases.
/// </summary>
public class AuditLogDatabasePostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private static string ScriptsDir([System.Runtime.CompilerServices.CallerFilePath] string file = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(file)!, "..", "..", "scripts"));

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

    private static string On(string database) => new NpgsqlConnectionStringBuilder(Admin!) { Database = database }.ConnectionString;

    private static async Task DropAsync(string database)
    {
        NpgsqlConnection.ClearAllPools();
        await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{database}\" WITH (FORCE)");
    }

    private static Task SetUpRolesAsync() =>
        ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));

    // ---------- names (no database) ----------

    [Theory]
    [InlineData("ezofis_Tenant_Acme", "log_ezofis_tenant_acme")]
    [InlineData("ezofis-tenant.1", "log_ezofistenant1")]
    public void NameFor_lowercases_and_strips(string tenantDb, string expected) =>
        Assert.Equal(expected, LogDatabaseCreator.NameFor(tenantDb, Guid.NewGuid()));

    [Fact]
    public void NameFor_falls_back_to_tenant_id_when_too_long_or_empty()
    {
        var id = Guid.NewGuid();
        Assert.Equal("log_" + id.ToString("N"), LogDatabaseCreator.NameFor(new string('a', 70), id));
        Assert.Equal("log_" + id.ToString("N"), LogDatabaseCreator.NameFor(null, id));
        Assert.Matches(LogDatabaseCreator.NamePattern(), LogDatabaseCreator.NameFor(new string('a', 70), id));
    }

    [Fact]
    public void Stored_connection_string_has_no_credentials()
    {
        var s = LogDatabaseCreator.WithoutCredentials("Host=pg;Port=5433;Database=ezofis_Tenant_X;Username=admin;Password=secret;SSL Mode=Require", "log_x");
        Assert.DoesNotContain("secret", s);
        Assert.DoesNotContain("admin", s, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("log_x", s);
        Assert.Contains("pg", s);
    }

    // ---------- log database ----------

    [Fact]
    public async Task Creates_log_database_where_writer_can_only_insert()
    {
        if (Admin is null) return;
        await SetUpRolesAsync();
        var name = "log_test_" + Guid.NewGuid().ToString("N")[..12];
        var creator = new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance);
        try
        {
            var stored = await creator.EnsureAsync(On("postgres"), name, CancellationToken.None);
            // Second run: database exists, schema re-applies cleanly.
            await creator.EnsureAsync(On("postgres"), name, CancellationToken.None);

            Assert.Contains(name, stored);
            Assert.Equal("ezofis_log_owner", await ScalarAsync(On(name), "SELECT pg_get_userbyid(datdba)::text FROM pg_database WHERE datname = current_database()"));
            Assert.Equal("ezofis_log_owner", await ScalarAsync(On(name), "SELECT tableowner::text FROM pg_tables WHERE schemaname = 'audit' AND tablename = 'events'"));
            // This month's partitions exist for App and Sandbox.
            var month = DateTime.UtcNow.ToString("yyyy_MM");
            Assert.NotNull(await ScalarAsync(On(name), $"SELECT to_regclass('audit.events_app_{month}')::text"));
            Assert.NotNull(await ScalarAsync(On(name), $"SELECT to_regclass('audit.events_sandbox_{month}')::text"));

            // Insert-only for the writer role, read-only for the reader role.
            await ExecAsync(On(name), """
                SET ROLE ezofis_log_writer;
                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, actor_type, source)
                VALUES (gen_random_uuid(), 'app', now(), gen_random_uuid(), 'access', 'role.updated', 'Role updated', 'user', 'api');
                """);
            var denied = await Assert.ThrowsAsync<PostgresException>(() =>
                ExecAsync(On(name), "SET ROLE ezofis_log_writer; UPDATE audit.events SET title = 'x';"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, denied.SqlState);
            Assert.Equal(1L, await ScalarAsync(On(name), "SET ROLE ezofis_log_reader; SELECT count(*) FROM audit.events;"));
        }
        finally
        {
            await DropAsync(name);
        }
    }

    [Fact]
    public async Task Rejects_names_that_are_not_log_databases()
    {
        var creator = new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance);
        await Assert.ThrowsAsync<ArgumentException>(() =>
            creator.EnsureAsync("Host=localhost", "ezofis_Tenant_x", CancellationToken.None));
    }

    // ---------- tenant outbox ----------

    [Fact]
    public async Task Outbox_schema_applies_twice()
    {
        if (Admin is null) return;
        var name = "ab_outbox_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{name}\"");
        try
        {
            var schema = new ActivityLogSchemaService();
            await schema.ApplyAuditOutboxSchemaAsync(On(name));
            await schema.ApplyAuditOutboxSchemaAsync(On(name));
            await ExecAsync(On(name), """INSERT INTO activitylog."AuditOutbox" ("Kind", "Payload") VALUES ('event', '{}')""");
            Assert.Equal(1L, await ScalarAsync(On(name), """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL"""));
        }
        finally
        {
            await DropAsync(name);
        }
    }

    // ---------- provisioner: App and Sandbox share one log database ----------

    private sealed class Factory(string connectionString) : IDbContextFactory<CatalogDbContext>
    {
        public CatalogDbContext CreateDbContext() =>
            new(new DbContextOptionsBuilder<CatalogDbContext>().UseNpgsql(connectionString).Options);
    }

    private sealed class FakeCreator : ILogDatabaseCreator
    {
        public List<string> Created { get; } = new();

        public Task<string> EnsureAsync(string tenantConnectionString, string logDatabaseName, CancellationToken cancellationToken)
        {
            Created.Add(logDatabaseName);
            return Task.FromResult("Host=pg;Database=" + logDatabaseName);
        }
    }

    private static async Task<string> CreateCatalogAsync(bool withLogColumns)
    {
        var name = "ab_catalog_" + Guid.NewGuid().ToString("N")[..12];
        await ExecAsync(On("postgres"), $"CREATE DATABASE \"{name}\"");
        await ExecAsync(On(name), """
            CREATE SCHEMA catalog;
            CREATE TABLE catalog."Tenants" (
                "Id" uuid PRIMARY KEY, "ConnectionString" text NOT NULL, "PairedTenantId" uuid NULL,
                "Environment" varchar(16) NOT NULL DEFAULT 'live', "IsActive" boolean NOT NULL DEFAULT true,
                "CreatedAtUtc" timestamptz NOT NULL DEFAULT now());
            """);
        if (withLogColumns)
            await ExecAsync(On(name), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_catalog_audit_log_database.sql")));
        return name;
    }

    private static async Task AddTenantAsync(string catalog, Guid id, string db, string environment, Guid? paired = null) =>
        await ExecAsync(On(catalog), $"""
            INSERT INTO catalog."Tenants" ("Id", "ConnectionString", "Environment", "PairedTenantId")
            VALUES ('{id}', 'Host=pg;Database={db};Username=a;Password=b', '{environment}', {(paired is null ? "NULL" : $"'{paired}'")})
            """);

    private static AuditLogDatabaseProvisioner Provisioner(string catalog, ILogDatabaseCreator creator, bool enabled = true) =>
        new(new Factory(On(catalog)), creator,
            Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions { Enabled = enabled }),
            NullLogger<AuditLogDatabaseProvisioner>.Instance);

    private static Task<object?> LogNameAsync(string catalog, Guid id) =>
        ScalarAsync(On(catalog), $"""SELECT "LogDatabaseName" FROM catalog."Tenants" WHERE "Id" = '{id}'""");

    [Fact]
    public async Task App_then_sandbox_share_the_apps_log_database()
    {
        if (Admin is null) return;
        var catalog = await CreateCatalogAsync(withLogColumns: true);
        try
        {
            var app = Guid.NewGuid();
            var sbx = Guid.NewGuid();
            var creator = new FakeCreator();
            await AddTenantAsync(catalog, app, "ezofis_Tenant_App1", "live");
            await Provisioner(catalog, creator).EnsureForTenantAsync(app, null, CancellationToken.None);

            // The sandbox is created before the catalog links the pair: signup passes the App id.
            await AddTenantAsync(catalog, sbx, "ezofis_Tenant_Sbx1", "sandbox");
            await Provisioner(catalog, creator).EnsureForTenantAsync(sbx, app, CancellationToken.None);

            Assert.Equal(["log_ezofis_tenant_app1"], creator.Created);
            Assert.Equal("log_ezofis_tenant_app1", await LogNameAsync(catalog, app));
            Assert.Equal("log_ezofis_tenant_app1", await LogNameAsync(catalog, sbx));
        }
        finally
        {
            await DropAsync(catalog);
        }
    }

    [Fact]
    public async Task Linked_pair_without_log_database_gets_one_named_after_the_app()
    {
        if (Admin is null) return;
        var catalog = await CreateCatalogAsync(withLogColumns: true);
        try
        {
            var app = Guid.NewGuid();
            var sbx = Guid.NewGuid();
            await AddTenantAsync(catalog, sbx, "ezofis_Tenant_Sbx2", "sandbox", paired: app);
            await AddTenantAsync(catalog, app, "ezofis_Tenant_App2", "live", paired: sbx);
            var creator = new FakeCreator();

            // Backfill reaches the sandbox first.
            await Provisioner(catalog, creator).EnsureForTenantAsync(sbx, app, CancellationToken.None);
            await Provisioner(catalog, creator).EnsureForTenantAsync(app, sbx, CancellationToken.None);

            Assert.Equal(["log_ezofis_tenant_app2"], creator.Created);
            Assert.Equal("log_ezofis_tenant_app2", await LogNameAsync(catalog, sbx));
            Assert.Equal("log_ezofis_tenant_app2", await LogNameAsync(catalog, app));
        }
        finally
        {
            await DropAsync(catalog);
        }
    }

    [Fact]
    public async Task Does_nothing_when_disabled_or_catalog_script_not_run()
    {
        if (Admin is null) return;
        var noColumns = await CreateCatalogAsync(withLogColumns: false);
        var withColumns = await CreateCatalogAsync(withLogColumns: true);
        try
        {
            var id = Guid.NewGuid();
            await AddTenantAsync(noColumns, id, "ezofis_Tenant_A", "live");
            await AddTenantAsync(withColumns, id, "ezofis_Tenant_A", "live");
            var creator = new FakeCreator();

            await Provisioner(noColumns, creator).EnsureForTenantAsync(id, null, CancellationToken.None);
            await Provisioner(withColumns, creator, enabled: false).EnsureForTenantAsync(id, null, CancellationToken.None);

            Assert.Empty(creator.Created);
            Assert.Equal(DBNull.Value, await LogNameAsync(withColumns, id));
        }
        finally
        {
            await DropAsync(noColumns);
            await DropAsync(withColumns);
        }
    }
}
