using System.Text.Json;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Reads a Classification block's settings from the workflow designer JSON (<c>settings.classification</c>). The block is found by
/// its id, which is the step's activity id. <c>routes[].when</c> is a category id, <c>other</c> or <c>unsure</c>.
/// </summary>
public static class WorkflowClassificationJson
{
    public const string Other = "other";
    public const string Unsure = "unsure";

    private static readonly JsonSerializerOptions Options = new() { PropertyNameCaseInsensitive = true };

    public sealed record Exclude(string? Question, double? Threshold);

    /// <summary>A category the user made. <see cref="Question"/>, threshold and excludes come from preparing it (tuning).</summary>
    public sealed record Category(
        string? Id, string? Label, string? Description = null, string? Question = null, double? Threshold = null,
        IReadOnlyList<Exclude>? Excludes = null);

    public sealed record Route(string? When, string? To);

    /// <param name="ReadFile">Read the ticket's file with OCR. On when not saved.</param>
    /// <param name="ReadForm">Read the ticket's form fields.</param>
    /// <param name="Fields">Labels of the form fields to read; empty means every filled field.</param>
    public sealed record ClassificationSettings(
        IReadOnlyList<Category>? Categories, IReadOnlyList<Route>? Routes, bool? ReadFile = null, bool? ReadForm = null,
        IReadOnlyList<string>? Fields = null)
    {
        /// <summary>The block set for this answer (category id, <c>other</c> or <c>unsure</c>), or null when no route is set.</summary>
        public string? TargetFor(string answer) =>
            Routes?.FirstOrDefault(r => string.Equals(r.When?.Trim(), answer, StringComparison.OrdinalIgnoreCase))?.To?.Trim() is { Length: > 0 } to
                ? to
                : null;
    }

    public static ClassificationSettings? TryRead(string? workflowJson, string? activityId)
    {
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(activityId))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("blocks", out var blocks) || blocks.ValueKind != JsonValueKind.Array)
                return null;
            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind == JsonValueKind.Object
                    && block.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
                    && string.Equals(id.GetString()?.Trim(), activityId.Trim(), StringComparison.OrdinalIgnoreCase))
                {
                    return block.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object
                        && settings.TryGetProperty("classification", out var c) && c.ValueKind == JsonValueKind.Object
                            ? c.Deserialize<ClassificationSettings>(Options)
                            : null;
                }
            }
        }
        catch (JsonException)
        {
            return null; // not a designer JSON we can read: the caller says the step has no settings
        }

        return null;
    }
}
