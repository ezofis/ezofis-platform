using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace SaaSApp.Api.Services.Requests;

/// <summary>
/// Finds the empty required fields of a form a stage must complete. Pure (no database). Mirrors the web app's check
/// (<c>useRequestConnectedForms.firstMissing</c> and <c>validateBeforeAction</c>), but only for what the server can be
/// sure about: a field that a form rule can hide, lock or un-require, and file fields (their value is an upload, not a
/// form value), are left to the web app, so the server never refuses what the web app allows.
/// </summary>
public static partial class FormCompletionRules
{
    [GeneratedRegex(@"reject|decline|forward|return|send\s*back|cancel|^\s*(save(\s+draft)?|hold|resume|reassign|request\s*info)\s*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex NeverBlockedActions();

    /// <summary>True for approve-type actions (Approve, Submit, a custom button...).</summary>
    public static bool IsChecked(string? action) =>
        !string.IsNullOrWhiteSpace(action) && !NeverBlockedActions().IsMatch(action);

    private static readonly HashSet<string> SkippedTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "HEADING", "LABEL", "DIVIDER", "PARAGRAPH", "CALCULATED", "FILE_UPLOAD", "IMAGE_UPLOAD",
    };

    /// <summary>
    /// The stage's field settings for one form, as the web's <c>stageFieldSettingsFor</c>: the stage's own for the first
    /// form, else <c>formFieldAccess[formId]</c> with the stage's users.
    /// </summary>
    public static JsonObject StageSettingsFor(JsonObject? stage, string formId, bool isFirstForm)
    {
        if (isFirstForm)
            return stage ?? [];
        var result = new JsonObject();
        if (stage?["formFieldAccess"] is JsonObject map)
        {
            var own = map.FirstOrDefault(p => string.Equals(p.Key.Trim(), formId.Trim(), StringComparison.OrdinalIgnoreCase)).Value;
            foreach (var (key, value) in own as JsonObject ?? [])
                result[key] = value?.DeepClone();
        }
        foreach (var key in new[] { "users", "selectedUsers" })
        {
            if (stage?[key] is { } users)
                result[key] = users.DeepClone();
        }
        return result;
    }

    /// <summary>Labels of the required fields that are still empty.</summary>
    /// <param name="formJson">The form design.</param>
    /// <param name="stageSettings">From <see cref="StageSettingsFor"/>.</param>
    /// <param name="valueOf">The field's value, looked up by any of the names given (id, jsonId, label); null when none.</param>
    /// <param name="isFirstForm">The request's own form, where a field the stage opens for editing counts even if the form locks it.</param>
    public static IReadOnlyList<string> Missing(
        string? formJson,
        JsonObject stageSettings,
        Guid userId,
        Func<IReadOnlyList<string>, JsonNode?> valueOf,
        bool isFirstForm)
    {
        var form = Unwrap(Parse(formJson));
        if (form is null)
            return [];

        var panels = Objects(form["panels"]).ToList();
        var fields = panels.SelectMany(p => Objects(p["fields"])).ToList();
        var byRule = FieldsChangedByRules(form, panels, fields);
        var opened = RequestDesignRules.StageEditableFieldIds(stageSettings, userId);
        var mandatory = (stageSettings["mandatoryFields"] as JsonArray ?? [])
            .Select(n => n?.ToString().Trim() ?? string.Empty)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var missing = new List<string>();
        foreach (var panel in panels)
        {
            if (PanelMayBeOff(panel) || Names(panel).Any(byRule.Contains))
                continue;

            foreach (var field in Objects(panel["fields"]))
            {
                var id = RequestDesignRules.Str(field, "id");
                var type = RequestDesignRules.Str(field, "type") ?? string.Empty;
                if (id is null || SkippedTypes.Contains(type) || Names(field).Any(byRule.Contains))
                    continue;
                if (RequestDesignRules.StageHidesField(stageSettings, id, userId))
                    continue;

                var formLocks = RequestDesignRules.FormHides(field) || RequestDesignRules.FormMakesReadOnly(field);
                var stageLocks = RequestDesignRules.AccessMode(stageSettings, "formEditAccess") switch
                {
                    "NONE" => true,
                    "CUSTOM" => opened?.Contains(id) != true,
                    _ => false,
                };
                var openedByStage = isFirstForm && opened?.Contains(id) == true;
                var requiredByForm = IsRequired(field) && !stageLocks && (!formLocks || openedByStage);

                if (!requiredByForm && !mandatory.Contains(id))
                    continue;
                if (!IsFilled(type, valueOf(Names(field).ToList())))
                    missing.Add(RequestDesignRules.Str(field, "label") ?? RequestDesignRules.Str(field, "name") ?? id);
            }
        }

        return missing;
    }

    /// <summary>The form's name when the design carries one.</summary>
    public static string? FormName(string? formJson)
    {
        var form = Unwrap(Parse(formJson));
        var general = (form?["settings"] as JsonObject)?["general"] as JsonObject;
        return RequestDesignRules.Str(general, "name") ?? RequestDesignRules.Str(general, "title") ?? RequestDesignRules.Str(form, "name");
    }

    /// <summary>True when the value counts as filled for this field type (a lenient copy of the web's <c>isFieldFilled</c>).</summary>
    public static bool IsFilled(string type, JsonNode? value)
    {
        var kind = type.ToUpperInvariant();
        var structured = kind is "MULTI_SELECT" or "MULTIPLE_CHOICE" or "TABLE" or "DYNAMIC_TABLE" or "MATRIX";
        if (structured && value is JsonValue text && text.TryGetValue<string>(out var raw)
            && raw.TrimStart() is ['[' or '{', ..] && Parse(raw) is { } parsed)
            value = parsed;

        if (kind is "YES_NO_TOGGLE" or "CONSENT")
            return value?.ToString().Trim().ToLowerInvariant() is "true" or "yes" or "1";

        return HasContent(value);
    }

    private static bool HasContent(JsonNode? node) => node switch
    {
        null => false,
        JsonArray array => array.Any(HasContent),
        // Keys starting with "_" are the web app's row bookkeeping, not what the person typed.
        JsonObject obj => obj.Any(p => !p.Key.StartsWith('_') && p.Key != "id" && HasContent(p.Value)),
        _ => !string.IsNullOrWhiteSpace(node.ToString()),
    };

    private static bool IsRequired(JsonObject field)
    {
        var validation = (field["settings"] as JsonObject)?["validation"] as JsonObject;
        return RequestDesignRules.Str(validation, "fieldRule") is "REQUIRED" or "MANDATORY"
            || True(validation, "required") || True(field, "required") || True(field, "isRequired") || True(field, "isMandatory");
    }

    private static bool PanelMayBeOff(JsonObject panel)
    {
        var settings = panel["settings"] as JsonObject;
        return True(settings, "hidden") || True(settings, "readOnly") || True(panel, "disabled")
            || RequestDesignRules.Str(settings, "visibility") == "HIDDEN"
            || settings?["logic"] is JsonArray { Count: > 0 };
    }

    /// <summary>Ids or names of fields and sections that some rule of the form can hide, lock or un-require.</summary>
    private static HashSet<string> FieldsChangedByRules(JsonObject form, List<JsonObject> panels, List<JsonObject> fields)
    {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void Add(JsonNode? node)
        {
            if (node is JsonArray array)
            {
                foreach (var item in array)
                    Add(item);
            }
            else if (node is JsonValue)
            {
                names.Add(node.ToString().Trim());
            }
        }

        foreach (var rule in Objects(form["rules"]))
        {
            foreach (var key in new[] { "actions", "then", "elseActions", "else" })
            {
                foreach (var action in Objects(rule[key]))
                {
                    foreach (var target in new[] { "targetFieldId", "targetFieldIds", "field", "controls" })
                        Add(action[target]);
                }
            }
        }

        var columns = fields.SelectMany(f => Objects(((f["settings"] as JsonObject)?["specific"] as JsonObject)?["tableColumns"]));
        foreach (var source in panels.Concat(fields).Concat(columns))
        {
            var settings = source["settings"] as JsonObject;
            if (settings?["logic"] is JsonArray { Count: > 0 })
                Add(source["id"]);

            var validation = settings?["validation"] as JsonObject;
            foreach (var key in new[] { "enableSettings", "readonlySettings" })
            {
                switch (validation?[key])
                {
                    case JsonArray rules:
                        foreach (var rule in rules.OfType<JsonObject>())
                            Add(rule["controls"]);
                        break;
                    // The object form targets the field it sits on.
                    case JsonObject own when own["conditions"] is JsonArray { Count: > 0 }:
                        Add(source["id"]);
                        break;
                }
            }
        }

        return names;
    }

    private static IEnumerable<string> Names(JsonObject node)
    {
        foreach (var key in new[] { "id", "jsonId", "name", "label" })
        {
            if (RequestDesignRules.Str(node, key) is { } name)
                yield return name;
        }
    }

    private static bool True(JsonObject? obj, string key) =>
        obj?[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    private static IEnumerable<JsonObject> Objects(JsonNode? node) => (node as JsonArray)?.OfType<JsonObject>() ?? [];

    public static JsonNode? Parse(string? json)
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
