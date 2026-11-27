using Npgsql;
using SaaSApp.Api.Middleware;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using SaaSApp.SharedKernel.Audit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// MCP slice S8a against a real Postgres: "via MCP" columns on the document timeline (N-06), repository automations
/// (N-11) and the permanent-delete dry run (N-16). Runs only when <c>AB_TEST_PG</c> holds an admin connection string;
/// each test gets its own scratch database.
/// </summary>
public class McpDocumentsPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");
    private static readonly Guid Tenant = Guid.Parse("44444444-4444-4444-4444-444444444444");

    private sealed class ScratchDb : IAsyncDisposable, ITenantConnectionProvider
    {
        public string Name { get; } = "s8a_docs_" + Guid.NewGuid().ToString("N")[..12];
        public string Conn => new NpgsqlConnectionStringBuilder(Admin!) { Database = Name }.ConnectionString;
        string? ITenantConnectionProvider.ConnectionString => Conn;
        public void SetConnectionString(string connectionString) { }

        public static async Task<ScratchDb> CreateAsync()
        {
            var db = new ScratchDb();
            await ExecAdminAsync($"CREATE DATABASE \"{db.Name}\"");
            await new RepositorySchemaService().ApplyBaseSchemaAsync(db.Conn);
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

    private sealed class FixedVia(RequestVia? via) : IRequestVia
    {
        public RequestVia? Current => via;
    }

    private sealed class NoSwitch : IRepositoryStorageSwitchService
    {
        public Task<StorageSwitchPreview?> PreviewAsync(Guid repositoryId, Guid tenantId, StorageSwitchTarget target, Guid? userId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<StorageSwitchStatus?> StartAsync(Guid repositoryId, Guid tenantId, StartStorageSwitchRequest request, Guid? userId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<StorageSwitchStatus?> GetLatestAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default) => Task.FromResult<StorageSwitchStatus?>(null);
        public Task RunAsync(Guid switchId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }

    [Fact]
    public async Task Base_schema_has_the_timeline_via_columns_and_passes_the_marker()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();

        Assert.Equal(1, await db.ScalarAsync(TenantSchemaEnsureHelper.RepositorySchemaMarkerSql));

        // A tenant from before N-06 fails the marker and is upgraded by the (idempotent) base schema.
        await db.ExecAsync("""ALTER TABLE repository."ItemTimelineEvents" DROP COLUMN "Via", DROP COLUMN "ViaClient", DROP COLUMN "ViaKeyHint";""");
        Assert.Null(await db.ScalarAsync(TenantSchemaEnsureHelper.RepositorySchemaMarkerSql));
        await new RepositorySchemaService().ApplyBaseSchemaAsync(db.Conn);
        Assert.Equal(1, await db.ScalarAsync(TenantSchemaEnsureHelper.RepositorySchemaMarkerSql));
    }

    [Fact]
    public async Task Timeline_rows_written_through_mcp_carry_via_client_and_key_hint()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();
        var repo = Guid.NewGuid();
        var item = Guid.NewGuid();

        var mcp = new RepositoryItemActivityService(db, null!, new FixedVia(new RequestVia("mcp", "Claude Code", "…a1b2")));
        await mcp.RecordTimelineEventAsync(repo, Tenant, item, "mcp", "Viewed via MCP", null, "User", "jordan@example.com", null, null);
        var web = new RepositoryItemActivityService(db, null!);
        await web.RecordTimelineEventAsync(repo, Tenant, item, "user", "Viewed", null, "User", "jordan@example.com", null, null);

        Assert.Equal("mcp|Claude Code|…a1b2", await db.ScalarAsync(
            """SELECT "Via" || '|' || "ViaClient" || '|' || "ViaKeyHint" FROM repository."ItemTimelineEvents" WHERE "Title" = 'Viewed via MCP';"""));
        Assert.Equal(DBNull.Value, await db.ScalarAsync("""SELECT "Via" FROM repository."ItemTimelineEvents" WHERE "Title" = 'Viewed';"""));

        // A tenant whose table has no via columns yet still gets the event (without via).
        await db.ExecAsync("""ALTER TABLE repository."ItemTimelineEvents" DROP COLUMN "Via", DROP COLUMN "ViaClient", DROP COLUMN "ViaKeyHint";""");
        await mcp.RecordTimelineEventAsync(repo, Tenant, item, "mcp", "Shared via MCP", null, "User", null, null, null);
        Assert.Equal(3L, await db.ScalarAsync("""SELECT COUNT(*) FROM repository."ItemTimelineEvents";"""));
    }

    [Fact]
    public async Task Automations_are_the_published_workflows_started_from_the_repository()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();
        var repo = Guid.NewGuid();
        var other = Guid.NewGuid();
        var published = Guid.NewGuid();
        await db.ExecAsync($"""
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE workflow."Workflows" ("Id" uuid PRIMARY KEY, "Name" text NOT NULL, "Status" int NOT NULL, "IsDeleted" boolean NOT NULL, "RepositoryId" text NULL);
            INSERT INTO workflow."Workflows" VALUES
                ('{published}', 'Contract review', 1, false, ' {repo.ToString().ToUpperInvariant()} '),
                ('{Guid.NewGuid()}', 'Draft review', 0, false, '{repo}'),
                ('{Guid.NewGuid()}', 'Deleted review', 1, true, '{repo}'),
                ('{Guid.NewGuid()}', 'Legacy', 1, false, '42');
            """);

        var result = await new RepositoryAutomationService(db).ListAsync([repo, other]);

        var only = Assert.Single(result[repo]);
        Assert.Equal(new RepositoryAutomationDto("workflow", published, "Contract review"), only);
        Assert.Empty(result[other]);
    }

    [Fact]
    public async Task Automations_are_empty_when_the_workflow_module_has_no_tables()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();
        var repo = Guid.NewGuid();

        Assert.Empty((await new RepositoryAutomationService(db).ListAsync([repo]))[repo]);
    }

    [Fact]
    public async Task Permanent_delete_dry_run_counts_documents_and_files_and_changes_nothing()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();
        var repo = Guid.NewGuid();
        var provider = Guid.NewGuid();
        const string items = "items_0000beef";
        await db.ExecAsync($"""
            INSERT INTO repository."StorageProviders" ("Id", "TenantId", "Code", "Name") VALUES ('{provider}', '{Tenant}', 'EZOFIS', 'EZOFIS');
            INSERT INTO repository."Repositories" ("Id", "TenantId", "Name", "StorageProviderId", "ItemsTableName", "StageTableName", "IsDeleted")
                VALUES ('{repo}', '{Tenant}', 'Invoices 2024', '{provider}', '{items}', '{items}_stage', true);
            CREATE TABLE repository.{items} (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, file_name text, file_path text,
                storage_provider_id uuid, is_deleted boolean NOT NULL DEFAULT false, created_at_utc timestamptz NOT NULL DEFAULT now());
            INSERT INTO repository.{items} (id, tenant_id, file_name, file_path, created_at_utc)
                SELECT gen_random_uuid(), '{Tenant}', 'doc' || n || '.pdf', 'files/doc' || n || '.pdf', now() + n * interval '1 second'
                FROM generate_series(1, 12) n;
            INSERT INTO repository.{items} (id, tenant_id, file_name, file_path, is_deleted) VALUES (gen_random_uuid(), '{Tenant}', 'old.pdf', 'files/old.pdf', true);
            """);
        var trash = new RepositoryTrashService(db, null!, null!, new NoSwitch(), Microsoft.Extensions.Logging.Abstractions.NullLogger<RepositoryTrashService>.Instance);

        var preview = (await trash.PreviewPurgeAsync(repo, Tenant))!;

        Assert.Equal(("Invoices 2024", 12, 13, (string?)null), (preview.Name, preview.Documents, preview.StoredFiles, preview.Blocked));
        Assert.Equal(10, preview.FirstDocuments.Count);
        Assert.Equal("doc1.pdf", preview.FirstDocuments[0].Name);
        Assert.Equal(13L, await db.ScalarAsync($"SELECT COUNT(*) FROM repository.{items}"));
        Assert.Null(await trash.PreviewPurgeAsync(Guid.NewGuid(), Tenant));
    }

    [Fact]
    public async Task Permanent_delete_dry_run_says_when_workflows_still_use_the_folder()
    {
        if (string.IsNullOrEmpty(Admin)) return;
        await using var db = await ScratchDb.CreateAsync();
        var repo = Guid.NewGuid();
        var provider = Guid.NewGuid();
        await db.ExecAsync($"""
            INSERT INTO repository."StorageProviders" ("Id", "TenantId", "Code", "Name") VALUES ('{provider}', '{Tenant}', 'EZOFIS', 'EZOFIS');
            INSERT INTO repository."Repositories" ("Id", "TenantId", "Name", "StorageProviderId", "ItemsTableName", "StageTableName", "IsDeleted")
                VALUES ('{repo}', '{Tenant}', 'Contracts', '{provider}', 'items_0000cafe', 'items_0000cafe_stage', true);
            CREATE SCHEMA IF NOT EXISTS workflow;
            CREATE TABLE workflow."Workflows" ("Id" uuid PRIMARY KEY, "Name" text NOT NULL, "Status" int NOT NULL, "IsDeleted" boolean NOT NULL, "RepositoryId" text NULL);
            INSERT INTO workflow."Workflows" VALUES ('{Guid.NewGuid()}', 'Review', 1, false, '{repo}');
            """);
        var trash = new RepositoryTrashService(db, null!, null!, new NoSwitch(), Microsoft.Extensions.Logging.Abstractions.NullLogger<RepositoryTrashService>.Instance);

        var preview = (await trash.PreviewPurgeAsync(repo, Tenant))!;

        Assert.Equal(0, preview.Documents);
        Assert.Contains("used by 1 workflow", preview.Blocked);
    }
}
