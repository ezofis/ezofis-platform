using System.Data.Common;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.Templates;

/// <summary>A row of <c>catalog.system_templates</c>. <c>Json</c> is <c>{ "card": {...}, "definition": {...} }</c>; the definition is optional.</summary>
public sealed record SystemTemplateRow(Guid Id, string Module, string Key, string Title, string Description, JsonObject Json, int SortOrder, bool IsActive);

/// <summary>
/// The templates of all tenants, kept in the shared catalog database (<c>catalog.system_templates</c>). The table is created on first use and
/// filled from <see cref="SystemTemplateCatalog"/> when empty, so the galleries keep working before and after staff edit anything.
/// </summary>
public interface ISystemTemplateStore
{
    Task<IReadOnlyList<SystemTemplateRow>> ListAsync(string? module, bool includeInactive, CancellationToken cancellationToken);
    Task<SystemTemplateRow?> GetAsync(string module, string key, CancellationToken cancellationToken);
    Task<SystemTemplateRow> UpsertAsync(SystemTemplateRow row, Guid? userId, CancellationToken cancellationToken);
    Task<bool> DeleteAsync(string module, string key, CancellationToken cancellationToken);
}

public sealed class SystemTemplateStore(IDbContextFactory<CatalogDbContext> catalogFactory) : ISystemTemplateStore
{
    private static readonly SemaphoreSlim EnsureLock = new(1, 1);
    private static bool _ready;

    private const string Columns = "id, module, key, title, description, json::text, sort_order, is_active";

    public async Task<IReadOnlyList<SystemTemplateRow>> ListAsync(string? module, bool includeInactive, CancellationToken ct)
    {
        await using var context = await OpenAsync(ct);
        await using var cmd = context.Connection.CreateCommand();
        cmd.CommandText = $"SELECT {Columns} FROM catalog.system_templates WHERE (@m::text IS NULL OR module = @m::text) AND (@all OR is_active) ORDER BY module, sort_order, title";
        Add(cmd, "m", module?.ToLowerInvariant());
        Add(cmd, "all", includeInactive);
        return await ReadAsync(cmd, ct);
    }

    public async Task<SystemTemplateRow?> GetAsync(string module, string key, CancellationToken ct)
    {
        await using var context = await OpenAsync(ct);
        await using var cmd = context.Connection.CreateCommand();
        cmd.CommandText = $"SELECT {Columns} FROM catalog.system_templates WHERE module = @m AND lower(key) = lower(@k)";
        Add(cmd, "m", module.ToLowerInvariant());
        Add(cmd, "k", key);
        return (await ReadAsync(cmd, ct)).FirstOrDefault();
    }

    public async Task<SystemTemplateRow> UpsertAsync(SystemTemplateRow row, Guid? userId, CancellationToken ct)
    {
        await using var context = await OpenAsync(ct);
        await using var cmd = context.Connection.CreateCommand();
        cmd.CommandText = """
            INSERT INTO catalog.system_templates (module, key, title, description, json, sort_order, is_active, created_by, updated_by)
            VALUES (@m, @k, @t, @d, @j::jsonb, @s, @a, @u, @u)
            ON CONFLICT (module, key) DO UPDATE SET
                title = EXCLUDED.title, description = EXCLUDED.description, json = EXCLUDED.json,
                sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active,
                updated_by = EXCLUDED.updated_by, updated_at = now()
            RETURNING id
            """;
        Add(cmd, "m", row.Module.ToLowerInvariant());
        Add(cmd, "k", row.Key);
        Add(cmd, "t", row.Title);
        Add(cmd, "d", row.Description);
        Add(cmd, "j", row.Json.ToJsonString());
        Add(cmd, "s", row.SortOrder);
        Add(cmd, "a", row.IsActive);
        Add(cmd, "u", userId);
        var id = (Guid)(await cmd.ExecuteScalarAsync(ct))!;
        return row with { Id = id };
    }

    public async Task<bool> DeleteAsync(string module, string key, CancellationToken ct)
    {
        await using var context = await OpenAsync(ct);
        await using var cmd = context.Connection.CreateCommand();
        cmd.CommandText = "DELETE FROM catalog.system_templates WHERE module = @m AND lower(key) = lower(@k)";
        Add(cmd, "m", module.ToLowerInvariant());
        Add(cmd, "k", key);
        return await cmd.ExecuteNonQueryAsync(ct) > 0;
    }

    private async Task<Scope> OpenAsync(CancellationToken ct)
    {
        var context = await catalogFactory.CreateDbContextAsync(ct);
        var connection = context.Database.GetDbConnection();
        if (connection.State != System.Data.ConnectionState.Open)
            await connection.OpenAsync(ct);
        if (!_ready)
            await EnsureAsync(connection, ct);
        return new Scope(context, connection);
    }

    private static async Task EnsureAsync(DbConnection connection, CancellationToken ct)
    {
        await EnsureLock.WaitAsync(ct);
        try
        {
            if (_ready)
                return;
            await using (var cmd = connection.CreateCommand())
            {
                cmd.CommandText = """
                    CREATE SCHEMA IF NOT EXISTS catalog;
                    CREATE TABLE IF NOT EXISTS catalog.system_templates (
                        id           uuid         NOT NULL DEFAULT gen_random_uuid(),
                        module       varchar(20)  NOT NULL,
                        key          varchar(64)  NOT NULL,
                        title        varchar(200) NOT NULL,
                        description  text         NOT NULL,
                        json         jsonb        NOT NULL,
                        sort_order   int          NOT NULL DEFAULT 0,
                        is_active    boolean      NOT NULL DEFAULT true,
                        created_by   uuid         NULL,
                        created_at   timestamptz  NOT NULL DEFAULT now(),
                        updated_by   uuid         NULL,
                        updated_at   timestamptz  NOT NULL DEFAULT now(),
                        CONSTRAINT pk_system_templates PRIMARY KEY (id),
                        CONSTRAINT uq_system_templates_module_key UNIQUE (module, key),
                        CONSTRAINT ck_system_templates_module CHECK (module IN ('workflows','agents','folders','forms','tables'))
                    );
                    CREATE INDEX IF NOT EXISTS ix_system_templates_module_active_sort ON catalog.system_templates (module, is_active, sort_order);
                    CREATE INDEX IF NOT EXISTS ix_system_templates_category ON catalog.system_templates ((json->'card'->>'category'));
                    """;
                await cmd.ExecuteNonQueryAsync(ct);
            }
            await SeedWhenEmptyAsync(connection, ct);
            _ready = true;
        }
        finally
        {
            EnsureLock.Release();
        }
    }

    /// <summary>
    /// Adds the built-in cards to a table that has no rows at all, so a new environment does not show empty galleries. A table with any
    /// row is left as staff made it. Staff hide a template they do not want; deleting every one brings them back at the next start.
    /// </summary>
    private static async Task SeedWhenEmptyAsync(DbConnection connection, CancellationToken ct)
    {
        await using (var any = connection.CreateCommand())
        {
            any.CommandText = "SELECT EXISTS (SELECT 1 FROM catalog.system_templates)";
            if (await any.ExecuteScalarAsync(ct) is true)
                return;
        }
        foreach (var row in BuiltInRows())
        {
            await using var cmd = connection.CreateCommand();
            // Another instance may be seeding at the same moment.
            cmd.CommandText = """
                INSERT INTO catalog.system_templates (module, key, title, description, json, sort_order)
                VALUES (@m, @k, @t, @d, @j::jsonb, @s)
                ON CONFLICT (module, key) DO NOTHING
                """;
            Add(cmd, "m", row.Module);
            Add(cmd, "k", row.Key);
            Add(cmd, "t", row.Title);
            Add(cmd, "d", row.Description);
            Add(cmd, "j", row.Json.ToJsonString());
            Add(cmd, "s", row.SortOrder);
            await cmd.ExecuteNonQueryAsync(ct);
        }
    }

    /// <summary>The built-in templates as table rows: a card each, no saved design, in their listed order within a module.</summary>
    public static IReadOnlyList<SystemTemplateRow> BuiltInRows() =>
        TemplateModules.All
            .SelectMany(module => SystemTemplateCatalog.ForModule(module).Select((t, i) => new SystemTemplateRow(
                Guid.Empty, module, t.Id, t.Title, t.Description,
                new JsonObject
                {
                    ["card"] = new JsonObject
                    {
                        ["category"] = t.Category,
                        ["icon"] = t.Icon,
                        ["strip"] = t.Strip,
                        ["tags"] = new JsonArray(t.Tags.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray()),
                        ["badge"] = t.Badge,
                    },
                },
                i, true)))
            .ToList();

    private static async Task<IReadOnlyList<SystemTemplateRow>> ReadAsync(DbCommand cmd, CancellationToken ct)
    {
        var rows = new List<SystemTemplateRow>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            var json = JsonNode.Parse(reader.GetString(5)) as JsonObject ?? new JsonObject();
            rows.Add(new SystemTemplateRow(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetString(4), json, reader.GetInt32(6), reader.GetBoolean(7)));
        }
        return rows;
    }

    private static void Add(DbCommand cmd, string name, object? value)
    {
        var p = cmd.CreateParameter();
        p.ParameterName = name;
        p.Value = value ?? DBNull.Value;
        cmd.Parameters.Add(p);
    }

    private sealed class Scope(CatalogDbContext context, DbConnection connection) : IAsyncDisposable
    {
        public DbConnection Connection { get; } = connection;
        public ValueTask DisposeAsync() => context.DisposeAsync();
    }

    /// <summary>The card the galleries show, read from a row's <c>json.card</c>.</summary>
    public static SystemTemplate ToCard(SystemTemplateRow row)
    {
        var card = row.Json["card"] as JsonObject;
        string? Text(string name) => card?[name]?.GetValue<string>();
        var tags = (card?["tags"] as JsonArray)?.Select(x => x?.GetValue<string>() ?? "").Where(x => x.Length > 0).ToList() ?? [];
        return new SystemTemplate(row.Key, row.Module, row.Title, row.Description, Text("category") ?? "", Text("icon") ?? "description", Text("strip"), tags, Text("badge"));
    }

    /// <summary>The saved design to copy, or null when the template has none yet.</summary>
    public static JsonNode? Definition(SystemTemplateRow row) => row.Json["definition"] as JsonObject;
}
