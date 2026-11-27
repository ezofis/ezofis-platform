namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Folder setting "Version Strategy → display": which versions of a file the folder's file list shows.
/// Versions are separate rows (<c>invoice.pdf</c>, <c>invoice_v2.pdf</c>, …; see
/// <see cref="RepositoryItemVersionService"/>). Stored in <c>repository."Repositories"."VersionDisplayMode"</c>;
/// NULL (folders saved before this setting) shows every version, as before.
/// </summary>
internal static class RepositoryVersionDisplay
{
    public const string Latest = "LATEST";
    public const string All = "ALL";
    public const string HistoryPanel = "HISTORY_PANEL";

    /// <summary>
    /// Accepts the stored codes or the folder wizard's labels ("Show Latest Version Only", "Show All Versions",
    /// "Version History Panel"). Null/blank = not sent (keep the current value on update).
    /// </summary>
    public static string? Normalize(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var key = value.Trim().ToUpperInvariant().Replace('_', ' ').Replace('-', ' ');
        return key switch
        {
            "LATEST" or "LATEST ONLY" or "LATEST VERSION ONLY" or "SHOW LATEST VERSION ONLY" => Latest,
            "ALL" or "ALL VERSIONS" or "SHOW ALL VERSIONS" => All,
            "HISTORY PANEL" or "VERSION HISTORY PANEL" => HistoryPanel,
            _ => throw new ArgumentException(
                "Unknown versionDisplayMode '" + value.Trim() + "'. Use LATEST, ALL or HISTORY_PANEL.")
        };
    }

    public static bool ShowsLatestOnly(string? storedMode) =>
        string.Equals(storedMode, Latest, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// WHERE clause keeping only the newest version of each file: per folder and base file name (the
    /// <c>_vN</c> suffix removed, case-insensitive), the highest version number, then the newest upload.
    /// The version number follows <see cref="RepositoryItemVersionService"/>: <c>file_version</c> when it is
    /// above 1, else the <c>_vN</c> suffix, else 1. Only visible rows compete, so when the newest version is
    /// deleted or archived the one before it is shown.
    /// </summary>
    public static string BuildLatestOnlyPredicate(
        string table, HashSet<string> tableColumns, string alias, string? versionStrategy)
    {
        var hasFolder = RepositoryItemTableColumns.Has(tableColumns, "FolderId");
        var hasFileVersion = RepositoryItemTableColumns.Has(tableColumns, "FileVersion");
        var hasCreated = RepositoryItemTableColumns.Has(tableColumns, "CreatedAtUtc");

        // Same rule as RepositoryVersionStrategy.FamilyBaseName: strip "_vN" (and, in a timestamp folder,
        // "_yyyyMMdd_HHmmss") just before the extension.
        var baseName = RepositoryVersionStrategy.FamilyBaseNameSql("v", versionStrategy);
        const string suffixVersion = @"COALESCE(substring(v.file_name from '(?i)_v([0-9]{1,9})(?:\.[^.]*)?$')::int, 1)";
        var versionNumber = hasFileVersion
            ? $"CASE WHEN v.file_version > 1 THEN v.file_version ELSE {suffixVersion} END"
            : suffixVersion;

        var partition = hasFolder ? $"v.folder_id, {baseName}" : baseName;
        var order = hasCreated
            ? $"{versionNumber} DESC, v.created_at_utc DESC, v.id DESC"
            : $"{versionNumber} DESC, v.id DESC";

        return $"""
            {alias}.id IN (
                SELECT ranked.id FROM (
                    SELECT v.id, ROW_NUMBER() OVER (PARTITION BY {partition} ORDER BY {order}) AS version_rank
                    FROM {table} v
                    WHERE v.repository_id = @RepositoryId AND {RepositoryItemVisibility.Predicate(tableColumns, "v")}
                ) ranked
                WHERE ranked.version_rank = 1)
            """;
    }
}
