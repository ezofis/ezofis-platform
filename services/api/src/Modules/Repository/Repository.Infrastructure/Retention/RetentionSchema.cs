using System.Collections.Concurrent;
using Npgsql;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// Creates the folder-retention tables and item columns on first use. Called only from retention code
/// (policy API, sweep, hold/restore), never from ordinary repository traffic, so a tenant that does not
/// use retention is never altered.
/// </summary>
internal static class RetentionSchema
{
    /// <summary>Lifecycle columns on every per-folder items table (physical snake_case names).</summary>
    public static readonly string[] ItemColumns =
        { "archived_at_utc", "deleted_at_utc", "purge_after_utc", "legal_hold", "retention_exempt" };

    private static readonly ConcurrentDictionary<string, byte> TablesApplied = new(StringComparer.Ordinal);
    private static readonly ConcurrentDictionary<string, byte> ColumnsApplied = new(StringComparer.Ordinal);

    public static async Task EnsureTablesAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var key = CacheKey(connection, "tables");
        if (TablesApplied.ContainsKey(key))
            return;

        var script = await LoadScriptAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(script, connection) { CommandTimeout = 120 };
        await cmd.ExecuteNonQueryAsync(cancellationToken);
        TablesApplied.TryAdd(key, 0);
    }

    /// <summary>
    /// Adds the lifecycle columns to one items table if any is missing. Metadata-only ALTER.
    /// Returns false when the folder has no items table yet (nothing uploaded); it gets the
    /// columns the first time retention runs after that.
    /// </summary>
    public static async Task<bool> EnsureItemColumnsAsync(
        NpgsqlConnection connection,
        string itemsTableName,
        CancellationToken cancellationToken)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(itemsTableName))
            throw new InvalidOperationException("Invalid repository items table name.");

        var key = CacheKey(connection, itemsTableName);
        if (ColumnsApplied.ContainsKey(key))
            return true;

        var existing = await RepositoryItemTableColumns.LoadAsync(connection, itemsTableName, cancellationToken);
        if (existing.Count == 0)
            return false;

        if (!ItemColumns.All(existing.Contains))
        {
            var sql = $"""
                ALTER TABLE repository.{itemsTableName}
                    ADD COLUMN IF NOT EXISTS archived_at_utc timestamptz NULL,
                    ADD COLUMN IF NOT EXISTS deleted_at_utc timestamptz NULL,
                    ADD COLUMN IF NOT EXISTS purge_after_utc timestamptz NULL,
                    ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
                    ADD COLUMN IF NOT EXISTS retention_exempt boolean NOT NULL DEFAULT false;
                """;
            await using var cmd = new NpgsqlCommand(sql, connection) { CommandTimeout = 120 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        ColumnsApplied.TryAdd(key, 0);
        return true;
    }

    private static string CacheKey(NpgsqlConnection connection, string suffix) =>
        $"{connection.Host}:{connection.Port}/{connection.Database}/{suffix}";

    internal static async Task<string> LoadScriptAsync(CancellationToken cancellationToken)
    {
        var asm = typeof(RetentionSchema).Assembly;
        var resourceName = asm.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith("CreateRetentionSchema.postgres.sql", StringComparison.OrdinalIgnoreCase))
            ?? throw new FileNotFoundException("CreateRetentionSchema.sql (postgres) is not embedded. Rebuild SaaSApp.Repository.Infrastructure.");
        await using var stream = asm.GetManifestResourceStream(resourceName)!;
        using var reader = new StreamReader(stream);
        return await reader.ReadToEndAsync(cancellationToken);
    }
}
