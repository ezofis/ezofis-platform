using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Api.Services.Forms;

/// <summary>A file field on a form and what it takes.</summary>
public sealed record FormFileField(string Id, bool ImagesOnly, IReadOnlyCollection<string> AllowedTypes, long MaxBytes)
{
    /// <summary>Why this field does not take the file; null when it does.</summary>
    public string? Refuse(string fileName, long size)
    {
        var type = Path.GetExtension(fileName).TrimStart('.').ToLowerInvariant();
        if (type.Length == 0 || FormFileFields.UnsafeTypes.Contains(type))
            return "This type of file can't be sent.";
        if (ImagesOnly && !FormFileFields.ImageTypes.Contains(type))
            return "Choose an image, for example a JPG or PNG.";
        if (AllowedTypes.Count > 0 && !AllowedTypes.Contains(type))
            return $"This field takes these files: {string.Join(", ", AllowedTypes)}.";
        return size > MaxBytes
            ? $"The file is too big. The most is {(MaxBytes / 1_048_576d).ToString("0.#", CultureInfo.InvariantCulture)} MB."
            : null;
    }
}

/// <summary>Reads the file fields of a saved form. File columns inside tables are not taken on a shared form.</summary>
public static class FormFileFields
{
    /// <summary>The most one file sent through a shared form can be. A field can ask for less.</summary>
    public const long MaxBytes = 25 * 1_048_576;

    public static readonly HashSet<string> ImageTypes = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "tif", "tiff"];

    /// <summary>Programs, scripts, and pages that could run code when someone opens them.</summary>
    public static readonly HashSet<string> UnsafeTypes =
    [
        "exe", "msi", "msp", "com", "scr", "pif", "cpl", "dll", "sys", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "mjs",
        "ws", "wsf", "wsh", "hta", "jar", "sh", "app", "apk", "dmg", "iso", "img", "vhd", "lnk", "url", "reg", "inf", "chm",
        "html", "htm", "xhtml", "shtml", "mht", "mhtml", "svg", "xml", "xsl", "php", "asp", "aspx", "jsp",
    ];

    public static IReadOnlyList<FormFileField> Read(JsonElement? formJson)
    {
        var fields = new List<FormFileField>();
        if (formJson is { } json)
            Walk(json, fields);
        return fields;
    }

    /// <summary>The itemId in a file answer; null when the field is empty.</summary>
    public static Guid? ItemId(JsonNode? answer)
    {
        if (answer is JsonArray list)
            answer = list.Count > 0 ? list[0] : null;
        return answer is JsonObject file
            && file["itemId"] is JsonValue value
            && value.TryGetValue(out string? text)
            && Guid.TryParse(text, out var id)
                ? id
                : null;
    }

    /// <summary>The file's own name without any path or characters a file name can't have.</summary>
    public static string CleanName(string fileName)
    {
        var name = fileName.Replace('\\', '/').Split('/')[^1];
        name = string.Concat(name.Where(c => !char.IsControl(c) && !"<>:\"|?*".Contains(c))).Trim().Trim('.');
        var extension = Path.GetExtension(name);
        var stem = Path.GetFileNameWithoutExtension(name);
        return (stem.Length > 120 ? stem[..120] : stem) + extension;
    }

    /// <summary>
    /// A name no other file has. A folder keeps files of the same name as versions of one document, so two people who both
    /// send "resume.pdf" would replace each other's.
    /// </summary>
    public static string StoredName(string name) =>
        $"{Path.GetFileNameWithoutExtension(name)} {DateTime.UtcNow:yyyyMMdd-HHmmss}-{Guid.NewGuid().ToString("N")[..6]}{Path.GetExtension(name)}";

    private static void Walk(JsonElement node, List<FormFileField> fields)
    {
        if (node.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in node.EnumerateArray())
                Walk(item, fields);
            return;
        }
        if (node.ValueKind != JsonValueKind.Object)
            return;

        var type = Text(node, "type")?.ToUpperInvariant();
        var id = Text(node, "id") ?? Text(node, "jsonId");
        if (type is "FILE_UPLOAD" or "IMAGE_UPLOAD" && id != null)
        {
            if (fields.All(f => f.Id != id))
                fields.Add(ReadField(node, id, type == "IMAGE_UPLOAD"));
            return;
        }
        if (type is "TABLE" or "DYNAMIC_TABLE")
            return;
        foreach (var property in node.EnumerateObject().Where(p => p.Value.ValueKind is JsonValueKind.Array or JsonValueKind.Object))
            Walk(property.Value, fields);
    }

    private static FormFileField ReadField(JsonElement field, string id, bool imagesOnly)
    {
        var types = new List<string>();
        var max = MaxBytes;
        if (field.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object
            && settings.TryGetProperty("validation", out var rules) && rules.ValueKind == JsonValueKind.Object)
        {
            if (rules.TryGetProperty("allowedFileTypes", out var allowed))
            {
                var raw = allowed.ValueKind switch
                {
                    JsonValueKind.Array => allowed.EnumerateArray().Select(x => x.ToString()),
                    JsonValueKind.String => allowed.GetString()!.Split(['\n', ',']),
                    _ => [],
                };
                types.AddRange(raw.Select(x => x.Trim().TrimStart('.').ToLowerInvariant()).Where(x => x.Length > 0).Distinct());
            }
            if (rules.TryGetProperty("maxFileSize", out var size)
                && double.TryParse(size.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var mb)
                && mb > 0)
                max = Math.Min(MaxBytes, (long)(mb * 1_048_576));
        }
        return new FormFileField(id, imagesOnly, types, max);
    }

    private static string? Text(JsonElement node, string name) =>
        node.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } text ? text : null;
}
