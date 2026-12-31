using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Reads a Prompt agent block's settings from the workflow designer JSON: <c>settings.promptAgent.step</c>
/// (<c>classification</c> / <c>ocr_to_json</c>), <c>settings.promptAgent.routes</c> (<c>[{ "when": "INVOICE", "to": blockId }]</c>)
/// and <c>settings.promptAgent.form</c> (answer -> form fields, the Agent node's <see cref="AgentNodeForm"/> shape).
/// A step that keeps its own prompt also has <c>prompt</c>, <c>model</c> and <c>format</c> (the answer format, see
/// <c>services/agents/app/agents/prompt_format.py</c>); it then has no <c>step</c>. Being in the workflow JSON, they are copied with it.
/// The block is found by its id, which is the step's activity id.
/// </summary>
public static class WorkflowPromptAgentJson
{
    public sealed record Route(string When, string To);

    /// <summary>
    /// What a step with its own prompt reads (<c>reads</c>): the newest file or all of them, the pages of each file, the form fields
    /// (all filled ones when <c>Fields</c> is empty) and the email. Not set: the newest file only.
    /// </summary>
    public sealed record Reads(bool AllFiles = false, int? Pages = null, bool Form = false, IReadOnlyList<string>? Fields = null, bool Email = false);

    public sealed record PromptAgentSettings(string? Step, IReadOnlyList<Route> Routes, AgentNodeForm? Form = null,
        string? Prompt = null, string? Model = null, JsonElement? Format = null,
        Reads? Reads = null)
    {
        /// <summary>The step keeps its own prompt; older steps use the prompt saved in the agents' table by <see cref="Step"/>.</summary>
        public bool HasOwnPrompt => !string.IsNullOrWhiteSpace(Prompt);

        /// <summary>
        /// The block to go to for this answer: the first route whose <c>when</c> (comma separated, case ignored) holds the answer,
        /// else the <c>*</c> route, else null.
        /// </summary>
        public string? TargetFor(string? answer)
        {
            var value = (answer ?? string.Empty).Trim();
            foreach (var route in Routes)
            {
                var words = route.When.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                if (value.Length > 0 && words.Any(w => string.Equals(w, value, StringComparison.OrdinalIgnoreCase)))
                    return route.To;
            }

            return Routes.FirstOrDefault(r => r.When.Trim() == "*")?.To;
        }
    }

    public static PromptAgentSettings? TryRead(string? workflowJson, string? activityId)
    {
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(activityId))
            return null;

        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            if (!TryGet(doc.RootElement, "blocks", out var blocks) || blocks.ValueKind != JsonValueKind.Array)
                return null;

            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object
                    || !string.Equals(ReadString(block, "id")?.Trim(), activityId.Trim(), StringComparison.OrdinalIgnoreCase))
                    continue;
                if (!TryGet(block, "settings", out var settings) || settings.ValueKind != JsonValueKind.Object
                    || !TryGet(settings, "promptAgent", out var prompt) || prompt.ValueKind != JsonValueKind.Object)
                    return null;

                var routes = new List<Route>();
                if (TryGet(prompt, "routes", out var list) && list.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in list.EnumerateArray())
                    {
                        if (item.ValueKind != JsonValueKind.Object)
                            continue;
                        var when = ReadString(item, "when");
                        var to = ReadString(item, "to");
                        if (!string.IsNullOrWhiteSpace(when) && !string.IsNullOrWhiteSpace(to))
                            routes.Add(new Route(when.Trim(), to.Trim()));
                    }
                }

                AgentNodeForm? form = null;
                if (TryGet(prompt, "form", out var formJson) && formJson.ValueKind == JsonValueKind.Object)
                {
                    try
                    {
                        form = formJson.Deserialize<AgentNodeForm>();
                    }
                    catch (JsonException)
                    {
                        form = null;
                    }
                }

                var step = ReadString(prompt, "step");
                return new PromptAgentSettings(
                    string.IsNullOrWhiteSpace(step) ? null : step.Trim(), routes, form,
                    ReadString(prompt, "prompt"), ReadString(prompt, "model"),
                    TryGet(prompt, "format", out var format) && format.ValueKind == JsonValueKind.Object ? format.Clone() : null,
                    TryGet(prompt, "reads", out var reads) ? ReadReads(reads) : null);
            }
        }
        catch (JsonException)
        {
            return null;
        }

        return null;
    }

    private static Reads? ReadReads(JsonElement reads)
    {
        if (reads.ValueKind != JsonValueKind.Object)
            return null;
        bool On(string name) => TryGet(reads, name, out var value) && value.ValueKind == JsonValueKind.True;
        var fields = TryGet(reads, "fields", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Where(f => f.ValueKind == JsonValueKind.String).Select(f => f.GetString()!).ToList()
            : null;
        var pages = TryGet(reads, "pages", out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out var n) ? n : (int?)null;
        return new Reads(On("allFiles"), pages, On("form"), fields, On("email"));
    }

    private static bool TryGet(JsonElement obj, string name, out JsonElement value)
    {
        value = default;
        if (obj.ValueKind != JsonValueKind.Object)
            return false;
        foreach (var property in obj.EnumerateObject())
        {
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = property.Value;
                return true;
            }
        }

        return false;
    }

    private static string? ReadString(JsonElement obj, string name) =>
        TryGet(obj, name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
