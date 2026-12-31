using System.Text.Json;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Rules for keeping a copy of a form or workflow design before it is overwritten.
/// A copy is kept only when the version being replaced was published; drafts that were never published are not kept.
/// </summary>
public static class DesignJsonBackup
{
    public const string FolderName = "Backup";

    public static bool IsNeeded(string? previousJson, string newJson) =>
        !string.IsNullOrWhiteSpace(previousJson)
        && !string.Equals(previousJson, newJson, StringComparison.Ordinal)
        && IsPublished(previousJson);

    /// <summary>For example <c>{id}_20261231-142501-123.json</c> (UTC), so names sort oldest first.</summary>
    public static string FileName(string id, DateTime utcNow) => $"{id}_{utcNow:yyyyMMdd-HHmmss-fff}.json";

    private static bool IsPublished(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            return TryGet(document.RootElement, "settings", out var settings)
                && TryGet(settings, "publish", out var publish)
                && TryGet(publish, "publishOption", out var option)
                && option.ValueKind == JsonValueKind.String
                && string.Equals(option.GetString()?.Trim(), "PUBLISHED", StringComparison.OrdinalIgnoreCase);
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool TryGet(JsonElement element, string name, out JsonElement value)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in element.EnumerateObject())
            {
                if (property.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                {
                    value = property.Value;
                    return true;
                }
            }
        }

        value = default;
        return false;
    }
}
