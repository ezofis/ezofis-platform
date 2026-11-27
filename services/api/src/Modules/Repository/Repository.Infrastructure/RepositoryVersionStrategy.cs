using System.Globalization;
using System.Text.RegularExpressions;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure;

/// <summary>
/// Folder setting "Version Strategy": what happens when a file is uploaded to a folder that already holds
/// a file with the same name (same folder-structure values + same base name, see
/// <see cref="RepositoryItemVersionMatcher"/>). Stored in <c>repository."Repositories"."VersionStrategy"</c>;
/// NULL (folders saved before this setting) behaves as <see cref="Incremental"/>, as before.
/// <list type="bullet">
/// <item><see cref="Incremental"/>: <c>Invoice.pdf</c>, <c>Invoice_v2.pdf</c>, <c>Invoice_v3.pdf</c>.</item>
/// <item><see cref="Timestamp"/>: <c>Invoice.pdf</c>, then <c>Invoice_20260101_100000.pdf</c> (UTC, to the second).</item>
/// <item><see cref="Replace"/>: the new upload keeps the name <c>Invoice.pdf</c> and the earlier file goes to the
/// trash. Its stored file stays where it was, so it can still be restored.</item>
/// </list>
/// Every upload still gets the next <c>file_version</c>, so the version order and "latest only" keep working.
/// </summary>
internal static class RepositoryVersionStrategy
{
    public const string Incremental = "INCREMENTAL";
    public const string Timestamp = "TIMESTAMP";
    public const string Replace = "REPLACE";

    private const string TimestampFormat = "yyyyMMdd_HHmmss";

    private static readonly Regex TimestampSuffix =
        new(@"_\d{8}_\d{6}$", RegexOptions.CultureInvariant);

    /// <summary>
    /// Accepts the stored codes or the folder wizard's labels ("Incremental Version", "Timestamp Version",
    /// "Replace Existing"). Null/blank = not sent (keep the current value on update).
    /// </summary>
    public static string? Normalize(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var key = value.Trim().ToUpperInvariant().Replace('_', ' ').Replace('-', ' ');
        return key switch
        {
            "INCREMENTAL" or "INCREMENTAL VERSION" => Incremental,
            "TIMESTAMP" or "TIMESTAMP VERSION" => Timestamp,
            "REPLACE" or "REPLACE EXISTING" => Replace,
            _ => throw new ArgumentException(
                "Unknown versionStrategy '" + value.Trim() + "'. Use INCREMENTAL, TIMESTAMP or REPLACE.")
        };
    }

    public static bool IsTimestamp(string? strategy) =>
        string.Equals(strategy, Timestamp, StringComparison.OrdinalIgnoreCase);

    public static bool IsReplace(string? strategy) =>
        string.Equals(strategy, Replace, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The name every version of a file shares: <c>_vN</c> removed and, in a timestamp folder, the
    /// <c>_yyyyMMdd_HHmmss</c> suffix too (<c>Invoice_20260101_100000.pdf</c> → <c>Invoice.pdf</c>).
    /// </summary>
    public static string FamilyBaseName(string fileName, string? strategy)
    {
        var baseName = RepositoryFilePathHelper.GetBaseFileName(fileName ?? string.Empty);
        if (!IsTimestamp(strategy) || string.IsNullOrWhiteSpace(baseName))
            return baseName;

        var ext = Path.GetExtension(baseName);
        var stem = Path.GetFileNameWithoutExtension(baseName);
        var stripped = TimestampSuffix.Replace(stem, string.Empty);
        if (string.IsNullOrWhiteSpace(stripped))
            return baseName;
        return string.IsNullOrEmpty(ext) ? stripped : stripped + ext;
    }

    /// <summary>File name shown for the upload that becomes <paramref name="fileVersion"/>.</summary>
    public static string BuildFileName(string baseFileName, int fileVersion, string? strategy, DateTime utcNow)
    {
        if (IsReplace(strategy))
            return RepositoryFilePathHelper.ApplyVersionToFileName(baseFileName, 1);

        if (IsTimestamp(strategy))
        {
            var first = RepositoryFilePathHelper.ApplyVersionToFileName(baseFileName, 1);
            if (fileVersion <= 1)
                return first;
            var ext = Path.GetExtension(first);
            var stem = Path.GetFileNameWithoutExtension(first);
            return $"{stem}_{utcNow.ToString(TimestampFormat, CultureInfo.InvariantCulture)}{ext}";
        }

        return RepositoryFilePathHelper.ApplyVersionToFileName(baseFileName, fileVersion);
    }

    /// <summary>
    /// Archive storage path. A timestamp file is stored under its own name; incremental and replace keep the
    /// <c>_vN</c> storage name, so a replaced file never overwrites the earlier one (which stays restorable).
    /// </summary>
    public static string BuildArchivePath(
        string repositoryName,
        IReadOnlyList<string> folderNames,
        string archiveBaseFileName,
        string fileName,
        int fileVersion,
        string? strategy) =>
        IsTimestamp(strategy)
            ? RepositoryFilePathHelper.BuildArchiveRelativePath(repositoryName, folderNames, fileName, 1)
            : RepositoryFilePathHelper.BuildArchiveRelativePath(repositoryName, folderNames, archiveBaseFileName, fileVersion);

    /// <summary>
    /// SQL expression (on <c>{alias}.file_name</c>) for <see cref="FamilyBaseName"/>, lower-cased.
    /// </summary>
    public static string FamilyBaseNameSql(string alias, string? strategy)
    {
        var withoutVersion = $@"regexp_replace(COALESCE({alias}.file_name, ''), '_v[0-9]+(\.[^.]*)?$', '\1', 'i')";
        return IsTimestamp(strategy)
            ? $@"lower(regexp_replace({withoutVersion}, '_[0-9]{{8}}_[0-9]{{6}}(\.[^.]*)?$', '\1'))"
            : $"lower({withoutVersion})";
    }
}
