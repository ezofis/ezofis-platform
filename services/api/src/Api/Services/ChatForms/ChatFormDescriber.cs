using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using SaaSApp.Api.Services.Requests;

namespace SaaSApp.Api.Services.ChatForms;

/// <summary>One field as the chat agent reads it (contracts/agent-builder/chat-api.md).</summary>
public sealed record ChatField(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("label")] string Label,
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("required")] bool Required,
    [property: JsonPropertyName("options"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Options = null,
    [property: JsonPropertyName("columns"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<ChatField>? Columns = null);

/// <summary>A form with the Conversational layout: the agent it names and the fields the person may fill at the start step.</summary>
public sealed record ChatFormDescription(string AgentSlug, IReadOnlyList<ChatField> Fields);

/// <summary>
/// Describes a stored form to a chat agent. Pure (no database). The field types mirror the web's <c>toChatForm</c>; who may fill a field
/// follows <see cref="RequestDesignRules.FieldLockReason"/> for the workflow's start step.
/// </summary>
public static class ChatFormDescriber
{
    public const string Layout = "CONVERSATIONAL";
    private const int MaxFields = 200;
    private const int MaxColumns = 50;
    private const int MaxOptions = 500;
    private const int MaxLabel = 200;

    // Types not listed (files, signature, calculated, layout...) are not filled by chat.
    private static readonly Dictionary<string, string> Types = new(StringComparer.OrdinalIgnoreCase)
    {
        ["SHORT_TEXT"] = "text", ["EMAIL"] = "text", ["FULL_NAME"] = "text", ["PHONE_NUMBER"] = "text", ["URL"] = "text",
        ["LONG_TEXT"] = "long_text", ["NUMBER"] = "number", ["CURRENCY_AMOUNT"] = "number", ["DATE"] = "date", ["DATE_TIME"] = "date_time",
        ["TIME"] = "time", ["YES_NO_TOGGLE"] = "boolean", ["SINGLE_SELECT"] = "choice", ["SINGLE_CHOICE"] = "choice",
        ["MULTI_SELECT"] = "multi_choice", ["MULTIPLE_CHOICE"] = "multi_choice", ["TABLE"] = "table", ["DYNAMIC_TABLE"] = "table",
    };

    /// <summary>The chat agent a stored form names, or null when it does not use the Conversational layout or names none.</summary>
    public static string? AgentOf(string? formJson)
    {
        var general = (Unwrap(Parse(formJson))?["settings"] as JsonObject)?["general"] as JsonObject;
        return string.Equals(RequestDesignRules.Str(general, "layout"), Layout, StringComparison.OrdinalIgnoreCase)
            ? RequestDesignRules.Str(general, "chatAgent")
            : null;
    }

    /// <summary>Null when the form does not use the Conversational layout, names no agent or has nothing to fill.</summary>
    public static ChatFormDescription? Describe(string? formJson, string? workflowJson, Guid userId)
    {
        var form = Unwrap(Parse(formJson));
        if (AgentOf(formJson) is not { } slug)
            return null;

        var start = Objects(RequestDesignRules.Root(workflowJson)?["blocks"])
            .FirstOrDefault(b => string.Equals(RequestDesignRules.Str(b, "type"), "START", StringComparison.OrdinalIgnoreCase));
        var stage = RequestDesignRules.Settings(start);

        var fields = new List<ChatField>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var panel in Objects(form!["panels"]).Concat(Objects(form["secondaryPanels"])))
        {
            foreach (var field in Objects(panel["fields"]))
            {
                if (fields.Count >= MaxFields)
                    break;
                var id = RequestDesignRules.Str(field, "id");
                // A field the form hides is not on screen, so the agent never fills it, even when the stage lists it as editable.
                if (id is null || !seen.Add(id) || RequestDesignRules.FormHides(field) || RequestDesignRules.FieldLockReason(stage, field, id, userId) is not null)
                    continue;
                if (Column(field, id) is not { } described)
                    continue;
                if (described.Type != "table")
                {
                    fields.Add(described);
                    continue;
                }

                var specific = (field["settings"] as JsonObject)?["specific"] as JsonObject;
                var columns = Objects(specific?["tableColumns"])
                    .Where(c => !RequestDesignRules.IsCalculated(c) && !RequestDesignRules.FormHides(c) && !RequestDesignRules.FormMakesReadOnly(c))
                    .Select(c => RequestDesignRules.Str(c, "id") is { } columnId ? Column(c, columnId) : null)
                    .Where(c => c is not null && c.Type != "table")
                    .Select(c => c!)
                    .Take(MaxColumns)
                    .ToList();
                if (columns.Count > 0)
                    fields.Add(described with { Columns = columns });
            }
        }

        return fields.Count == 0 ? null : new ChatFormDescription(slug, fields);
    }

    private static ChatField? Column(JsonObject field, string id)
    {
        if (!Types.TryGetValue(RequestDesignRules.Str(field, "type") ?? string.Empty, out var type))
            return null;
        var label = RequestDesignRules.Str(field, "label") ?? RequestDesignRules.Str(field, "name") ?? id;
        if (label.Length > MaxLabel)
            label = label[..MaxLabel];
        var options = type is "choice" or "multi_choice" ? Options(field) : null;
        return new ChatField(id, label, type, Required(field), options);
    }

    private static bool Required(JsonObject field)
    {
        var settings = field["settings"] as JsonObject;
        var general = settings?["general"] as JsonObject;
        var validation = settings?["validation"] as JsonObject;
        return True(general, "required") || True(validation, "required") || True(field, "required") || True(field, "isRequired") || True(field, "isMandatory")
            || (RequestDesignRules.Str(general, "visibility")?.StartsWith("REQUIRE", StringComparison.OrdinalIgnoreCase) ?? false)
            || RequestDesignRules.Str(validation, "fieldRule")?.ToUpperInvariant() is "REQUIRED" or "MANDATORY"; // the form builder saves REQUIRED
    }

    /// <summary>The listed choices; null when the form fetches them itself, so any text is accepted.</summary>
    private static List<string>? Options(JsonObject field)
    {
        var specific = (field["settings"] as JsonObject)?["specific"] as JsonObject;
        var names = RequestDesignRules.Str(specific, "customOptions") is { } custom
            ? custom.Split([',', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
            : ((specific?["options"] ?? field["options"]) as JsonArray ?? [])
                .Select(o => o switch
                {
                    JsonValue v when v.TryGetValue<string>(out var s) => s,
                    JsonObject o2 => RequestDesignRules.Str(o2, "name") ?? RequestDesignRules.Str(o2, "label") ?? RequestDesignRules.Str(o2, "value"),
                    _ => null,
                })
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Select(s => s!.Trim())
                .ToList();
        return names.Count == 0 ? null : names.Distinct().Take(MaxOptions).ToList();
    }

    private static bool True(JsonObject? obj, string key) =>
        obj?[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    private static IEnumerable<JsonObject> Objects(JsonNode? node) => (node as JsonArray)?.OfType<JsonObject>() ?? [];

    private static JsonNode? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonNode.Parse(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // Stored forms may be wrapped in formJson / _json, as an object or as text.
    private static JsonObject? Unwrap(JsonNode? node)
    {
        for (var depth = 0; depth < 4; depth++)
        {
            if (node is JsonValue value && value.TryGetValue<string>(out var text))
                node = Parse(text);
            else if (node is JsonObject obj && (obj["_json"] ?? obj["formJson"]) is { } inner)
                node = inner;
            else
                break;
        }
        return node as JsonObject;
    }
}
