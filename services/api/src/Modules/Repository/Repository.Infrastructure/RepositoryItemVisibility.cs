using System.Collections.Concurrent;
using Npgsql;

namespace SaaSApp.Repository.Infrastructure;

/// <summary>
/// The one rule for "can users see this document": not deleted, and not hidden by retention
/// (<c>archived_at_utc IS NULL</c>). Folder lists, facets, browse, related documents, share links, AI summary
/// and item counts all use it, so a hidden document disappears everywhere at once.
/// The retention columns are added to a folder's items table only when retention first touches it, so the
/// hidden check is added only when the column exists: folders that never used retention need no change.
/// </summary>
internal static class RepositoryItemVisibility
{
    public const string ArchivedColumn = "archived_at_utc";

    private static readonly ConcurrentDictionary<string, (bool Has, DateTime CheckedUtc)> Cache = new(StringComparer.Ordinal);
    private static readonly TimeSpan RecheckMissing = TimeSpan.FromMinutes(1);

    /// <summary>SQL predicate (no leading AND) for a visible document, given the table's columns.</summary>
    public static string Predicate(HashSet<string>? tableColumns, string? alias = null)
    {
        var p = string.IsNullOrEmpty(alias) ? string.Empty : alias + ".";
        return tableColumns != null && tableColumns.Contains(ArchivedColumn)
            ? $"{p}is_deleted = false AND {p}{ArchivedColumn} IS NULL"
            : $"{p}is_deleted = false";
    }

    /// <summary>
    /// Visible documents plus the ones retention archived or put in the bin. Only for an admin opening one of those
    /// from the retention screens (to check it before unarchiving, restoring or deleting it); everywhere else
    /// they stay hidden.
    /// </summary>
    public static string PredicateIncludingRetained(HashSet<string>? tableColumns, string? alias = null)
    {
        if (tableColumns == null || !tableColumns.Contains(ArchivedColumn) || !tableColumns.Contains("purge_after_utc"))
            return Predicate(tableColumns, alias);
        var p = string.IsNullOrEmpty(alias) ? string.Empty : alias + ".";
        return $"(({Predicate(tableColumns, alias)}) OR {p}{ArchivedColumn} IS NOT NULL OR ({p}is_deleted = true AND {p}purge_after_utc IS NOT NULL))";
    }

    /// <summary>
    /// The same predicate for call sites that have not loaded the table's columns. "Has the column" is cached for good
    /// (columns are never dropped); "does not have it yet" is re-checked after a minute.
    /// </summary>
    public static async Task<string> PredicateAsync(
        NpgsqlConnection connection, string itemsTableName, string? alias, CancellationToken cancellationToken)
    {
        var p = string.IsNullOrEmpty(alias) ? string.Empty : alias + ".";
        return await HasArchivedColumnAsync(connection, itemsTableName, cancellationToken)
            ? $"{p}is_deleted = false AND {p}{ArchivedColumn} IS NULL"
            : $"{p}is_deleted = false";
    }

    private static async Task<bool> HasArchivedColumnAsync(NpgsqlConnection connection, string itemsTableName, CancellationToken cancellationToken)
    {
        var key = $"{connection.Host}:{connection.Port}/{connection.Database}/{itemsTableName}";
        if (Cache.TryGetValue(key, out var hit) && (hit.Has || DateTime.UtcNow - hit.CheckedUtc < RecheckMissing))
            return hit.Has;

        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'repository' AND table_name = @Table AND column_name = 'archived_at_utc';
            """, connection);
        cmd.Parameters.AddWithValue("@Table", itemsTableName);
        var has = await cmd.ExecuteScalarAsync(cancellationToken) != null;
        Cache[key] = (has, DateTime.UtcNow);
        return has;
    }
}
