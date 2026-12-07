using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Services.Files;

/// <summary>Field values of a document filed with <c>ocr: true</c>: what the person sent, plus what OCR read for the rest.</summary>
public static class UploadOcr
{
    /// <summary>The same size limit as <c>POST /api/uploadAndIndex/uploadForOcr</c>.</summary>
    public const long MaxBytes = 104_857_600;

    /// <summary>
    /// The person's values always win. A field OCR read is added only when the person sent nothing for it (names compare
    /// without case, spaces or punctuation) and OCR found a value.
    /// </summary>
    public static (Dictionary<string, string> Merged, Dictionary<string, string> Filled) Merge(
        IReadOnlyDictionary<string, string> given,
        IReadOnlyList<UploadIndexFieldDto>? read)
    {
        var merged = new Dictionary<string, string>(given, StringComparer.OrdinalIgnoreCase);
        var filled = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var taken = new HashSet<string>(given.Keys.Select(Key), StringComparer.Ordinal);

        foreach (var field in read ?? [])
        {
            if (string.IsNullOrWhiteSpace(field.Name) || string.IsNullOrWhiteSpace(field.Value) || !taken.Add(Key(field.Name)))
                continue;
            merged[field.Name] = field.Value;
            filled[field.Name] = field.Value;
        }

        return (merged, filled);
    }

    private static string Key(string name) => new(name.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
}
