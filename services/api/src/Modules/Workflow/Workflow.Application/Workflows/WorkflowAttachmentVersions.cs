using System.Text.Json;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// A request's document can have several attachment rows: the original upload, edited versions
/// (<c>NAME_v2.docx</c>) and converted or signed PDFs (<c>NAME.pdf</c>, <c>NAME_v2.pdf</c>), all in
/// the same repository. These helpers find the newest row of the document a file field points at,
/// so a sub-process gets the latest file rather than the original upload.
/// </summary>
public static partial class WorkflowAttachmentVersions
{
    /// <summary>
    /// The newest attachment of the document held by a file field: the row whose item id is
    /// <paramref name="itemId"/> (or, failing that, the newest row bound to <paramref name="fieldId"/>),
    /// then the most recently created row in the same repository with the same name stem.
    /// </summary>
    public static WorkflowAttachmentRowDto? FindNewest(
        IReadOnlyList<WorkflowAttachmentRowDto> attachments,
        Guid? itemId,
        string? fieldId)
    {
        var usable = attachments.Where(a => a.ItemId is { } id && id != Guid.Empty && a.RepositoryId is { } r && r != Guid.Empty).ToList();
        var source = itemId is { } wanted && wanted != Guid.Empty
            ? usable.FirstOrDefault(a => a.ItemId == wanted)
            : null;
        if (source == null && !string.IsNullOrWhiteSpace(fieldId))
        {
            source = usable
                .Where(a => string.Equals(a.FormJsonId?.Trim(), fieldId.Trim(), StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(a => a.CreatedAtUtc)
                .FirstOrDefault();
        }

        if (source == null)
            return null;

        var stem = Stem(source.FileName);
        if (stem.Length == 0)
            return source;

        return usable
            .Where(a => a.RepositoryId == source.RepositoryId && Stem(a.FileName) == stem)
            .OrderByDescending(a => a.CreatedAtUtc)
            .FirstOrDefault() ?? source;
    }

    /// <summary>File name without extension and without a trailing <c>_vN</c>, lower-cased.</summary>
    public static string Stem(string? fileName)
    {
        var name = Path.GetFileNameWithoutExtension(fileName?.Trim() ?? "");
        return VersionSuffix().Replace(name, "").Trim().ToLowerInvariant();
    }

    /// <summary>
    /// The item id a saved file-field value points at: a GUID ("N" or "D"), or a JSON object
    /// (or array of objects) with <c>itemId</c> / <c>fileId</c>.
    /// </summary>
    public static Guid? ReadItemId(string? raw)
    {
        var text = raw?.Trim();
        if (string.IsNullOrEmpty(text))
            return null;
        if (Guid.TryParse(text, out var id))
            return id;
        if (text[0] is not ('{' or '['))
            return null;

        try
        {
            using var doc = JsonDocument.Parse(text);
            var element = doc.RootElement;
            if (element.ValueKind == JsonValueKind.Array)
                element = element.EnumerateArray().FirstOrDefault(e => e.ValueKind == JsonValueKind.Object);
            if (element.ValueKind != JsonValueKind.Object)
                return null;
            foreach (var name in new[] { "itemId", "fileId", "id" })
            {
                if (element.TryGetProperty(name, out var value)
                    && value.ValueKind == JsonValueKind.String
                    && Guid.TryParse(value.GetString(), out id))
                    return id;
            }
        }
        catch (JsonException)
        {
        }

        return null;
    }

    [GeneratedRegex(@"_v\d+$", RegexOptions.IgnoreCase)]
    private static partial Regex VersionSuffix();
}
