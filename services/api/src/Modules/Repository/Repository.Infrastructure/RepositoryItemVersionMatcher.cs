using System.Text.RegularExpressions;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure;

/// <summary>
/// One rule for "is this the same document?" used by every upload and archive path (manual upload,
/// workflow archive, AP agent refile after OCR): same folder (= same folder-structure values, the
/// caller filters by folder) and same base file name. A match becomes the next version
/// (<c>file_version</c> + 1) instead of a new document.
/// </summary>
internal static class RepositoryItemVersionMatcher
{
    private static readonly Regex VersionSuffixRegex =
        new(@"_v(\d+)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>
    /// True when <paramref name="existingFileName"/> is a version of <paramref name="baseFileName"/>:
    /// <c>invoice.pdf</c>, <c>invoice_v2.pdf</c>, <c>INVOICE_V3.PDF</c> all match <c>invoice.pdf</c>.
    /// Case-insensitive, because OneDrive and Google Drive treat paths that way: two names that differ only
    /// in case would land on the same cloud file.
    /// </summary>
    public static bool IsSameFile(string? existingFileName, string? baseFileName)
    {
        if (string.IsNullOrWhiteSpace(existingFileName) || string.IsNullOrWhiteSpace(baseFileName))
            return false;

        var existing = RepositoryFilePathHelper.GetBaseFileName(existingFileName);
        var target = RepositoryFilePathHelper.GetBaseFileName(baseFileName);
        return !string.IsNullOrWhiteSpace(existing)
            && string.Equals(existing, target, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Next <c>file_version</c> for <paramref name="baseFileName"/> among the rows already in the folder
    /// (1 when none match). A row's version is the larger of its <c>file_version</c> column and the
    /// <c>_vN</c> suffix in its name, so older rows saved without the column still count.
    /// </summary>
    public static int NextVersion(
        IEnumerable<(string? FileName, int? FileVersion)> existingInFolder,
        string baseFileName)
    {
        var max = 0;
        foreach (var (fileName, fileVersion) in existingInFolder)
        {
            if (!IsSameFile(fileName, baseFileName))
                continue;

            var version = Math.Max(fileVersion ?? 1, VersionFromName(fileName!));
            if (version > max)
                max = version;
        }

        return max + 1;
    }

    /// <summary>SQL <c>ILIKE</c> prefix (stem + <c>%</c>) with <c>%</c>, <c>_</c> and <c>\</c> escaped.</summary>
    public static string BuildStemPrefixPattern(string baseFileName)
    {
        var stem = Path.GetFileNameWithoutExtension(RepositoryFilePathHelper.GetBaseFileName(baseFileName));
        var escaped = stem
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);
        return escaped + "%";
    }

    internal static int VersionFromName(string fileName)
    {
        var stem = Path.GetFileNameWithoutExtension(Path.GetFileName(fileName.Trim()));
        var match = VersionSuffixRegex.Match(stem);
        return match.Success && int.TryParse(match.Groups[1].Value, out var v) && v > 0 ? v : 1;
    }
}
