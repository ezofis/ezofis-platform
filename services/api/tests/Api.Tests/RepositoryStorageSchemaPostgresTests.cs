using Npgsql;
using SaaSApp.Api.Middleware;
using SaaSApp.Repository.Infrastructure.Services;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The repository base schema (run at signup and by RepositorySchemaEnsuringMiddleware) must include cloud storage:
/// storage bindings (StorageProviders.ConnectorId / RootPath, no unique (TenantId, Code)) and StorageSwitches.
/// New trial tenants on dev lacked them and could not save a folder with Google Drive storage.
/// Runs only when <c>AB_TEST_PG</c> holds an admin connection string; each test gets its own scratch database.
/// </summary>
public class RepositoryStorageSchemaPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private sealed class ScratchDb : IAsyncDisposable
    {
        public string Name { get; } = "ab_repo_storage_" + Guid.NewGuid().ToString("N")[..12];
        public string Conn => new NpgsqlConnectionStringBuilder(Admin!) { Database = Name }.ConnectionString;

        public static async Task<ScratchDb> CreateAsync()
        {
            var db = new ScratchDb();
            await ExecAdminAsync($"CREATE DATABASE \"{db.Name}\"");
            return db;
        }

        public async ValueTask DisposeAsync()
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAdminAsync($"DROP DATABASE IF EXISTS \"{Name}\" WITH (FORCE)");
        }

        private static async Task ExecAdminAsync(string sql)
        {
            await using var admin = new NpgsqlConnection(Admin);
            await admin.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, admin);
            await cmd.ExecuteNonQueryAsync();
        }

        public async Task ExecAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            await cmd.ExecuteNonQueryAsync();
        }

        public async Task<object?> ScalarAsync(string sql)
        {
            await using var c = new NpgsqlConnection(Conn);
            await c.OpenAsync();
            await using var cmd = new NpgsqlCommand(sql, c);
            return await cmd.ExecuteScalarAsync();
        }
    }

    private static async Task AssertCloudStorageSchemaAsync(ScratchDb db)
    {
        Assert.Equal(1, await db.ScalarAsync(TenantSchemaEnsureHelper.RepositorySchemaMarkerSql));
        Assert.NotNull(await db.ScalarAsync(
            "SELECT 1 FROM information_schema.columns WHERE table_schema = 'repository' AND table_name = 'StorageProviders' AND column_name = 'RootPath'"));
        Assert.Null(await db.ScalarAsync(
            "SELECT 1 FROM pg_constraint WHERE conname = 'UQ_StorageProviders_TenantId_Code'"));

        // Two Google Drive bindings (different connectors) for one tenant, as the folder storage step creates them.
        var tenant = Guid.NewGuid();
        await db.ExecAsync($"""
            INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name") VALUES ('{tenant}', 'EZOFIS', 'EZOFIS');
            INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name", "ConnectorId") VALUES ('{tenant}', 'GOOGLEDRIVE', 'Google Drive', '{Guid.NewGuid()}');
            INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name", "ConnectorId") VALUES ('{tenant}', 'GOOGLEDRIVE', 'Google Drive', '{Guid.NewGuid()}');
            INSERT INTO repository."StorageSwitches" ("Id", "TenantId", "RepositoryId", "Mode", "Status", "ToStorageProviderId")
                VALUES ('{Guid.NewGuid()}', '{tenant}', '{Guid.NewGuid()}', 'move', 'Queued', '{Guid.NewGuid()}');
            """);
        Assert.Equal(3L, await db.ScalarAsync($"SELECT COUNT(*) FROM repository.\"StorageProviders\" WHERE \"TenantId\" = '{tenant}'"));
    }

    [Fact]
    public async Task New_tenant_base_schema_includes_cloud_storage()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();

        await new RepositorySchemaService().ApplyBaseSchemaAsync(db.Conn);
        await new RepositorySchemaService().ApplyBaseSchemaAsync(db.Conn); // idempotent

        await AssertCloudStorageSchemaAsync(db);
    }

    [Fact]
    public async Task Tenant_from_before_cloud_storage_fails_the_marker_and_is_upgraded_by_the_base_schema()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();

        // The StorageProviders shape tenant databases had before cloud storage.
        await db.ExecAsync("""
            CREATE SCHEMA repository;
            CREATE TABLE repository."StorageProviders" (
                "Id" uuid NOT NULL DEFAULT gen_random_uuid() CONSTRAINT "PK_StorageProviders" PRIMARY KEY,
                "TenantId" uuid NOT NULL,
                "Code" varchar(32) NOT NULL,
                "Name" varchar(128) NOT NULL,
                "ConfigJson" text NULL,
                "IsActive" boolean NOT NULL DEFAULT true,
                "CreatedAtUtc" timestamptz NOT NULL DEFAULT now(),
                "ModifiedAtUtc" timestamptz NULL,
                "CreatedBy" uuid NULL,
                "ModifiedBy" uuid NULL,
                "IsDeleted" boolean NOT NULL DEFAULT false,
                CONSTRAINT "UQ_StorageProviders_TenantId_Code" UNIQUE ("TenantId", "Code"));
            CREATE TABLE repository."Repositories" ("Id" uuid PRIMARY KEY);
            """);
        Assert.Null(await db.ScalarAsync(TenantSchemaEnsureHelper.RepositorySchemaMarkerSql));

        await db.ExecAsync("DROP TABLE repository.\"Repositories\"");
        await new RepositorySchemaService().ApplyBaseSchemaAsync(db.Conn);

        await AssertCloudStorageSchemaAsync(db);
    }
}
