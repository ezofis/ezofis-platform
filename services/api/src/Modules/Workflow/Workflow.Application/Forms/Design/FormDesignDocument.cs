using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Application.Forms.Design;

/// <summary>
/// The stored designer JSON of one form, edited in place so that everything the form builder keeps and this API does not know
/// about survives. Rules live where the builder edits them (<c>settings.logic</c> of a field or panel), formulas in
/// <c>settings.specific.formulaTokens</c> and the form's <c>settings.rules</c> calculations.
/// </summary>
public sealed partial class FormDesignDocument
{
    private static readonly string[] Actions = ["show", "hide", "require", "enable", "disable"];

    /// <summary>API operator → the builder's condition word.</summary>
    private static readonly (string Op, string Stored)[] Conditions =
    [
        ("equals", "IS"), ("not_equals", "IS_NOT"), ("contains", "CONTAINS"), ("not_contains", "NOT_CONTAINS"),
        ("empty", "EMPTY"), ("not_empty", "NOT_EMPTY"), ("greater_than", "GT"), ("less_than", "LT"),
    ];

    private FormDesignDocument(JsonObject root) => Root = root;

    public JsonObject Root { get; }

    /// <summary>Content hash of the stored JSON text (N-12).</summary>
    public static string Etag(string storedJson) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(storedJson)))[..32];

    /// <summary>True when <paramref name="ifMatch"/> (with or without quotes) names <paramref name="etag"/>.</summary>
    public static bool Matches(string ifMatch, string etag)
    {
        var value = ifMatch.Trim();
        if (value.StartsWith("W/", StringComparison.Ordinal))
            value = value[2..];
        return string.Equals(value.Trim('"'), etag, StringComparison.OrdinalIgnoreCase);
    }

    public static FormDesignDocument Parse(string storedJson)
    {
        try
        {
            var node = JsonNode.Parse(storedJson, new JsonNodeOptions { PropertyNameCaseInsensitive = true });
            if (node is JsonObject root)
                return new FormDesignDocument(root);
        }
        catch (JsonException)
        {
            // Reported below.
        }

        throw new FormDesignException(422, "invalid", "The stored form definition cannot be read. Open it in the form builder and save it again.");
    }

    public static FormDesignDocument New(string name, string description, string type) => Parse(new JsonObject
    {
        ["uid"] = Guid.NewGuid().ToString("D"),
        ["isDeleted"] = false,
        ["panels"] = new JsonArray(NewPanel("")),
        ["secondaryPanels"] = new JsonArray(),
        ["settings"] = new JsonObject
        {
            ["general"] = new JsonObject { ["name"] = name, ["description"] = description, ["layout"] = "CLASSIC", ["type"] = type },
            ["publish"] = new JsonObject { ["publishOption"] = "DRAFT" },
            ["rules"] = new JsonArray(),
        },
    }.ToJsonString());

    public string ToJson() => Root.ToJsonString();

    // ---------------------------------------------------------------------------------------------------------- reading

    public static string Text(JsonNode? node) => node switch
    {
        JsonValue v when v.TryGetValue<string>(out var s) => s,
        JsonValue v => v.ToJsonString(),
        _ => "",
    };

    private static JsonObject Child(JsonObject parent, string key)
    {
        if (parent[key] is JsonObject existing)
            return existing;
        var created = new JsonObject(new JsonNodeOptions { PropertyNameCaseInsensitive = true });
        parent[key] = created;
        return created;
    }

    private static JsonArray ArrayOf(JsonObject parent, string key)
    {
        if (parent[key] is JsonArray existing)
            return existing;
        var created = new JsonArray();
        parent[key] = created;
        return created;
    }

    public string Name => Text(Root["settings"]?["general"]?["name"]);
    public string FormType => Text(Root["settings"]?["general"]?["type"]);
    public bool IsPublished => string.Equals(Text(Root["settings"]?["publish"]?["publishOption"]), "PUBLISHED", StringComparison.OrdinalIgnoreCase);

    public IEnumerable<JsonObject> Panels => (Root["panels"] as JsonArray)?.OfType<JsonObject>() ?? [];

    public IEnumerable<JsonObject> FieldsOf(JsonObject panel) => (panel["fields"] as JsonArray)?.OfType<JsonObject>() ?? [];

    public IEnumerable<JsonObject> Fields => Panels.SelectMany(FieldsOf);

    public static string Id(JsonObject node) => Text(node["id"]);

    public static string TypeOf(JsonObject field) => Text(field["type"]).ToUpperInvariant();

    /// <summary>The title entries are stored under (<see cref="FormFieldDto.ControlName"/>).</summary>
    public static string LabelOf(JsonObject field) =>
        new FormFieldDto { Id = Id(field), Label = Text(field["label"]), Name = Text(field["name"]) }.ControlName();

    /// <summary>Two labels with the same key would share an entry column.</summary>
    public static string LabelKey(string label) => new(label.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());

    public static bool IsRequired(JsonObject field) =>
        string.Equals(Text(field["settings"]?["validation"]?["fieldRule"]), "REQUIRED", StringComparison.OrdinalIgnoreCase);

    public JsonObject? TryField(string reference)
    {
        var wanted = reference.Trim();
        return Fields.FirstOrDefault(f => Id(f) == wanted)
            ?? Fields.Where(f => string.Equals(LabelOf(f), wanted, StringComparison.OrdinalIgnoreCase)).Take(2).ToList() switch
            {
                [var only] => only,
                _ => null,
            };
    }

    public JsonObject Field(string? reference) =>
        TryField(reference ?? "") ?? throw FormDesignException.NotFound($"Field \"{reference}\"");

    public JsonObject Panel(string? reference)
    {
        var wanted = (reference ?? "").Trim();
        return Panels.FirstOrDefault(p => Id(p) == wanted)
            ?? Panels.FirstOrDefault(p => wanted.Length > 0 && string.Equals(Text(p["settings"]?["title"]), wanted, StringComparison.OrdinalIgnoreCase))
            ?? throw FormDesignException.NotFound($"Panel \"{reference}\"");
    }

    private JsonObject PanelOfField(JsonObject field) => Panels.First(p => FieldsOf(p).Contains(field));

    public static List<FormulaPart> FormulaOf(JsonObject field) =>
        (field["settings"]?["specific"]?["formulaTokens"] as JsonArray)?.OfType<JsonObject>()
            .Select(t => new FormulaPart(Text(t["type"]), Text(t["value"]))).ToList() ?? [];

    public static List<string> OptionsOf(JsonObject field)
    {
        var specific = field["settings"]?["specific"];
        var raw = Text(specific?["customOptions"]);
        var separator = string.Equals(Text(specific?["separateOptionsUsing"]), "NEWLINE", StringComparison.OrdinalIgnoreCase) ? '\n' : ',';
        return raw.Split(separator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
    }

    public static (string FormId, string Column)? LookupOf(JsonObject field)
    {
        var specific = field["settings"]?["specific"];
        return string.Equals(Text(specific?["optionsType"]), "MASTER", StringComparison.OrdinalIgnoreCase)
            ? (Text(specific?["masterFormId"]), Text(specific?["masterFormColumn"]))
            : null;
    }

    // ------------------------------------------------------------------------------------------------------- operations

    /// <summary>Applies one operation and returns the panel or field it made or changed (null for removals and rules).</summary>
    public JsonObject? Apply(FormDesignChange change) => change.Op?.Trim().ToLowerInvariant() switch
    {
        "panel_add" => AddPanel(change),
        "field_add" => AddField(change),
        "field_update" => UpdateField(change),
        "field_remove" => RemoveField(change),
        "field_move" => MoveField(change),
        "rules_set" => SetRules(change.Rules ?? throw FormDesignException.Invalid("rules is required (an empty list removes every rule).")),
        _ => throw FormDesignException.Invalid("op must be panel_add, field_add, field_update, field_remove, field_move or rules_set."),
    };

    private static JsonObject NewPanel(string title) => new()
    {
        ["id"] = Guid.NewGuid().ToString("D"),
        ["fields"] = new JsonArray(),
        ["settings"] = new JsonObject { ["title"] = title, ["description"] = "" },
    };

    private JsonObject AddPanel(FormDesignChange change)
    {
        var title = change.Title?.Trim();
        if (string.IsNullOrEmpty(title))
            throw FormDesignException.Invalid("title is required.");
        var panels = ArrayOf(Root, "panels");
        var index = string.IsNullOrWhiteSpace(change.AfterPanelId) ? panels.Count : panels.IndexOf(Panel(change.AfterPanelId)) + 1;
        var panel = NewPanel(title);
        panels.Insert(index, panel);
        return panel;
    }

    private string CheckLabel(string? label, JsonObject? self)
    {
        var value = label?.Trim() ?? "";
        if (value.Length is 0 or > 200)
            throw FormDesignException.Invalid("label is required (at most 200 characters).");
        if (value.Contains('{') || value.Contains('}'))
            throw FormDesignException.Invalid("A label cannot contain { or }.");
        var key = LabelKey(value);
        var clash = Fields.FirstOrDefault(f => f != self && !FormFieldType.IsStatic(TypeOf(f)) && (string.Equals(LabelOf(f), value, StringComparison.OrdinalIgnoreCase) || (key.Length > 0 && LabelKey(LabelOf(f)) == key)));
        if (clash != null)
            throw new FormDesignException(422, "duplicate_label", $"Another field is already called \"{LabelOf(clash)}\". Labels must be unique because entries are stored under them.");
        return value;
    }

    private JsonObject AddField(FormDesignChange change)
    {
        var type = FormFieldType.Find(change.Type)
            ?? throw FormDesignException.Invalid($"Unknown field type \"{change.Type}\". Read the field types first.");
        var label = CheckLabel(change.Label, null);
        var panel = !string.IsNullOrWhiteSpace(change.PanelId)
            ? Panel(change.PanelId)
            : !string.IsNullOrWhiteSpace(change.AfterFieldId)
                ? PanelOfField(Field(change.AfterFieldId))
                : Panels.LastOrDefault() ?? AddEmptyPanel();
        var fields = ArrayOf(panel, "fields");
        var index = fields.Count;
        if (!string.IsNullOrWhiteSpace(change.AfterFieldId))
        {
            var after = Field(change.AfterFieldId);
            if (PanelOfField(after) != panel)
                throw FormDesignException.Invalid("after_field_id is not in that panel.");
            index = fields.IndexOf(after) + 1;
        }

        var field = DefaultField(type.Type, label);
        fields.Insert(index, field);
        if (change.Required is { } required)
            SetRequired(field, required);
        ApplySettings(field, change.Settings ?? new FormFieldSettingsInput());
        if (type.CanHaveFormula && FormulaOf(field).Count == 0)
            throw FormDesignException.Invalid("A calculated field needs settings.formula.");
        if (type.Type == "TABLE" && field["settings"]!["specific"]!["tableColumns"] is not JsonArray { Count: > 0 })
            throw FormDesignException.Invalid("A table needs settings.columns.");
        return field;
    }

    private JsonObject AddEmptyPanel()
    {
        var panel = NewPanel("");
        ArrayOf(Root, "panels").Add(panel);
        return panel;
    }

    /// <summary>The same defaults the form builder gives a new field (apps/web/src/helpers/new-field.ts).</summary>
    private static JsonObject DefaultField(string type, string label)
    {
        var wide = type is "FILE_UPLOAD" or "IMAGE_UPLOAD" or "PARAGRAPH" or "TABLE" or "LONG_TEXT" or "DIVIDER";
        var calculated = type == "CALCULATED";
        var validation = new JsonObject { ["fieldRule"] = "OPTIONAL", ["contentRule"] = "", ["maximum"] = "", ["minimum"] = "" };
        var specific = new JsonObject { ["customOptions"] = "", ["optionsType"] = "CUSTOM", ["separateOptionsUsing"] = "COMMA", ["defaultValue"] = "" };
        validation["contentRule"] = type switch { "SHORT_TEXT" => "TEXT", "EMAIL" => "EMAIL", "URL" => "URL", "PHONE_NUMBER" => "PHONE", _ => "" };
        if (type == "IMAGE_UPLOAD")
            validation["allowedFileTypes"] = new JsonArray("IMAGE");
        if (type == "YES_NO_TOGGLE")
            specific["customOptions"] = "Yes,No";
        if (calculated)
            validation["isCalculationEnabled"] = true;

        return (JsonObject)JsonNode.Parse(new JsonObject
        {
            ["id"] = Guid.NewGuid().ToString("D"),
            ["label"] = label,
            ["type"] = type,
            ["settings"] = new JsonObject
            {
                ["general"] = new JsonObject
                {
                    ["hideLabel"] = false,
                    ["placeholder"] = "",
                    ["tooltip"] = "",
                    ["size"] = wide ? "col-12" : "col-6",
                    ["readOnly"] = calculated,
                    ["visibility"] = calculated ? "READ_ONLY" : "NORMAL",
                },
                ["specific"] = specific,
                ["validation"] = validation,
                ["lookupSettings"] = new JsonObject { ["columnName"] = "", ["connectionId"] = 0 },
            },
        }.ToJsonString(), new JsonNodeOptions { PropertyNameCaseInsensitive = true })!;
    }

    private JsonObject UpdateField(FormDesignChange change)
    {
        var field = Field(change.FieldId);
        if (change.Type != null && !string.Equals(change.Type.Trim(), TypeOf(field), StringComparison.OrdinalIgnoreCase))
            throw FormDesignException.Invalid("A field's type cannot be changed here. Add a new field, or change it in the form builder.");
        if (change.Label != null && change.Label.Trim() != LabelOf(field))
        {
            var label = CheckLabel(change.Label, field);
            field["label"] = label;
            if (field.ContainsKey("name"))
                field["name"] = label;
        }

        if (change.Required is { } required)
            SetRequired(field, required);
        if (change.Settings != null)
            ApplySettings(field, change.Settings);
        return field;
    }

    private static void SetRequired(JsonObject field, bool required)
    {
        if (required && FormFieldType.IsStatic(TypeOf(field)))
            throw FormDesignException.Invalid("A field that holds no value cannot be required.");
        Child(Child(field, "settings"), "validation")["fieldRule"] = required ? "REQUIRED" : "OPTIONAL";
    }

    private void ApplySettings(JsonObject field, FormFieldSettingsInput input)
    {
        var type = TypeOf(field);
        var known = FormFieldType.Find(type);
        foreach (var (name, given) in new (string, bool)[]
                 {
                     ("placeholder", input.Placeholder != null), ("help", input.Help != null), ("width", input.Width != null),
                     ("read_only", input.ReadOnly != null), ("hidden", input.Hidden != null), ("default", input.Default != null),
                     ("options", input.Options != null), ("lookup", input.Lookup != null), ("formula", input.Formula != null),
                     ("min", input.Min != null), ("max", input.Max != null), ("pattern", input.Pattern != null),
                     ("columns", input.Columns != null), ("text", input.Text != null),
                 })
        {
            if (given && known?.Settings.Contains(name) != true)
                throw FormDesignException.Invalid($"The setting \"{name}\" does not apply to a {type} field.");
        }

        var settings = Child(field, "settings");
        var general = Child(settings, "general");
        var specific = Child(settings, "specific");
        var validation = Child(settings, "validation");

        if (input.Placeholder != null) general["placeholder"] = input.Placeholder;
        if (input.Help != null) general["tooltip"] = input.Help;
        if (input.Width != null)
            general["size"] = input.Width.Trim().ToLowerInvariant() switch
            {
                "full" => "col-12",
                "half" => "col-6",
                _ => throw FormDesignException.Invalid("width is full or half."),
            };
        if (input.ReadOnly != null || input.Hidden != null)
        {
            var visibility = Text(general["visibility"]);
            var hidden = input.Hidden ?? visibility == "HIDDEN";
            var readOnly = input.ReadOnly ?? visibility == "READ_ONLY";
            general["visibility"] = hidden ? "HIDDEN" : readOnly ? "READ_ONLY" : "NORMAL";
            general["readOnly"] = readOnly;
            general["hidden"] = hidden;
        }

        if (input.Default != null) specific["defaultValue"] = input.Default;
        if (input.Options != null && input.Lookup != null)
            throw FormDesignException.Invalid("Give options or lookup, not both.");
        if (input.Options != null)
        {
            var options = input.Options.Select(o => o.Trim()).Where(o => o.Length > 0).ToList();
            if (options.Any(o => o.Contains('\n')))
                throw FormDesignException.Invalid("An option cannot contain a line break.");
            var newline = options.Any(o => o.Contains(','));
            specific["customOptions"] = string.Join(newline ? "\n" : ",", options);
            specific["separateOptionsUsing"] = newline ? "NEWLINE" : "COMMA";
            specific["optionsType"] = "CUSTOM";
        }

        if (input.Lookup != null)
        {
            if (string.IsNullOrWhiteSpace(input.Lookup.FormId) || string.IsNullOrWhiteSpace(input.Lookup.Column))
                throw FormDesignException.Invalid("lookup needs form_id and column.");
            specific["optionsType"] = "MASTER";
            specific["masterFormId"] = input.Lookup.FormId.Trim();
            specific["masterFormColumn"] = input.Lookup.Column.Trim();
        }

        if (input.Min != null) validation["minimum"] = input.Min.Value.ToString(CultureInfo.InvariantCulture);
        if (input.Max != null) validation["maximum"] = input.Max.Value.ToString(CultureInfo.InvariantCulture);
        if (input.Pattern != null) validation["customRegex"] = input.Pattern;
        if (input.Text != null) specific["textContent"] = input.Text;
        if (input.Columns != null) SetColumns(specific, input.Columns);
        if (input.Formula != null) SetFormula(field, specific, input.Formula);
    }

    private static void SetColumns(JsonObject specific, List<FormColumnInput> columns)
    {
        // Columns that keep their name keep their id and settings, so saved table rows still line up.
        var existing = (specific["tableColumns"] as JsonArray)?.OfType<JsonObject>().ToList() ?? [];
        var result = new JsonArray();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var column in columns)
        {
            var label = column.Label?.Trim() ?? "";
            var type = column.Type?.Trim().ToUpperInvariant() ?? "SHORT_TEXT";
            if (label.Length == 0 || !seen.Add(label))
                throw FormDesignException.Invalid("Every table column needs its own label.");
            var old = existing.FirstOrDefault(c => string.Equals(Text(c["name"]), label, StringComparison.OrdinalIgnoreCase)
                || string.Equals(Text(c["label"]), label, StringComparison.OrdinalIgnoreCase));
            if (old == null && !FormFieldType.ColumnTypes.Contains(type))
                throw FormDesignException.Invalid($"A table column can be {string.Join(", ", FormFieldType.ColumnTypes)}.");
            var node = old?.DeepClone() as JsonObject
                ?? new JsonObject { ["id"] = Guid.NewGuid().ToString("D"), ["name"] = label, ["type"] = type, ["size"] = "MEDIUM" };
            if (column.Options != null)
            {
                var columnSettings = Child(Child(node, "settings"), "specific");
                columnSettings["customOptions"] = string.Join(",", column.Options.Select(o => o.Trim()).Where(o => o.Length > 0));
                columnSettings["optionsType"] = "CUSTOM";
            }

            result.Add((JsonNode)node);
        }

        specific["tableColumns"] = result;
    }

    private void SetFormula(JsonObject field, JsonObject specific, string formula)
    {
        var self = Id(field);
        var parts = FormFormula.Parse(formula, name =>
        {
            var target = Field(name);
            if (Id(target) == self || DependsOn(target, self, []))
                throw FormDesignException.Invalid("A formula cannot use itself, directly or through another calculated field.");
            return Id(target);
        });
        specific["formulaTokens"] = new JsonArray(parts.Select(p => (JsonNode)new JsonObject { ["type"] = p.Type, ["value"] = p.Value }).ToArray());

        var rules = ArrayOf(Child(Root, "settings"), "rules");
        RemoveCalculations(self);
        rules.Add((JsonNode)new JsonObject
        {
            ["id"] = Guid.NewGuid().ToString("D"),
            ["name"] = $"Calculation - {LabelOf(field)}",
            ["isConditionalRule"] = false,
            ["groupLogic"] = "ANY",
            ["conditions"] = new JsonArray(),
            ["calculations"] = new JsonArray(new JsonObject
            {
                ["id"] = Guid.NewGuid().ToString("D"),
                ["fieldId"] = self,
                ["columnId"] = "",
                ["formula"] = new JsonArray(parts.Select(p => (JsonNode)new JsonObject
                {
                    ["id"] = Guid.NewGuid().ToString("D"),
                    ["name"] = p.Value switch
                    {
                        _ when p.Type != "OPERATOR" => p.Type,
                        "+" => "PLUS",
                        "-" => "MINUS",
                        "*" => "MULTIPLY",
                        "/" => "DIVIDE",
                        "(" => "LEFT_PARANTHESES",
                        _ => "RIGHT_PARANTHESES",
                    },
                    ["value"] = p.Value,
                    ["label"] = p.Type == "FIELD" ? LabelOf(Field(p.Value)) : p.Value,
                }).ToArray()),
            }),
        });
    }

    private bool DependsOn(JsonObject field, string wanted, HashSet<string> visited)
    {
        if (!visited.Add(Id(field)))
            return false;
        return FormulaOf(field).Where(p => p.Type == "FIELD")
            .Any(p => p.Value == wanted || (TryField(p.Value) is { } next && DependsOn(next, wanted, visited)));
    }

    /// <summary>Drops this field's own unconditional calculation (conditional ones are the app's and stay).</summary>
    private void RemoveCalculations(string fieldId)
    {
        if (Root["settings"]?["rules"] is not JsonArray rules)
            return;
        foreach (var rule in rules.OfType<JsonObject>().ToList())
        {
            if (Text(rule["isConditionalRule"]) == "true" || rule["calculations"] is not JsonArray calculations)
                continue;
            foreach (var calculation in calculations.OfType<JsonObject>().Where(c => Text(c["fieldId"]) == fieldId && Text(c["columnId"]).Length == 0).ToList())
                calculations.Remove(calculation);
            if (calculations.Count == 0 && rule["actions"] is not JsonArray { Count: > 0 })
                rules.Remove(rule);
        }
    }

    /// <summary>Rules and formulas of this form that read the field; it cannot be removed while any exists.</summary>
    public List<FormFieldUse> InternalUses(JsonObject field)
    {
        var id = Id(field);
        var uses = new List<FormFieldUse>();
        foreach (var other in Fields.Where(f => f != field))
        {
            if (FormulaOf(other).Any(p => p.Value == id || p.Value.Split(['.', ':', '|']).Contains(id)))
                uses.Add(new FormFieldUse("formula", Id(other), $"Formula of {LabelOf(other)}"));
        }

        foreach (var (target, name) in Fields.Where(f => f != field).Select(f => (f, LabelOf(f))).Concat(Panels.Select(p => (p, "panel " + Text(p["settings"]?["title"])))))
        {
            if (LogicOf(target).Any(r => Text(r["fieldId"]) == id))
                uses.Add(new FormFieldUse("rule", Id(target), $"Show, hide or require rule of {name}"));
        }

        // Everything else in the definition that names the field (master fill, parent field, conditional settings, form rules).
        var copy = (JsonObject)Root.DeepClone();
        var clone = FormDesignDocument.Parse(copy.ToJsonString());
        var self = clone.Fields.First(f => Id(f) == id);
        ((JsonArray)clone.PanelOfField(self)["fields"]!).Remove(self);
        clone.RemoveCalculations(id);
        foreach (var node in clone.Fields.Concat(clone.Panels))
        {
            (node["settings"] as JsonObject)?.Remove("logic");
            (node["settings"]?["specific"] as JsonObject)?.Remove("formulaTokens");
        }

        if (uses.Count == 0 && clone.ToJson().Contains($"\"{id}\"", StringComparison.Ordinal))
            uses.Add(new FormFieldUse("rule", id, "Another setting of this form (open it in the form builder)"));
        return uses;
    }

    private JsonObject? RemoveField(FormDesignChange change)
    {
        var field = Field(change.FieldId);
        var uses = InternalUses(field);
        if (uses.Count > 0)
            throw InUse(LabelOf(field), uses);
        ((JsonArray)PanelOfField(field)["fields"]!).Remove(field);
        RemoveCalculations(Id(field));
        return null;
    }

    public static FormDesignException InUse(string label, IReadOnlyList<FormFieldUse> uses) => new(
        409,
        "field_in_use",
        $"\"{label}\" is still used: {string.Join("; ", uses.Select(u => u.Name).Distinct())}. Remove those uses first.",
        new JsonObject { ["uses"] = JsonSerializer.SerializeToNode(uses) });

    private JsonObject MoveField(FormDesignChange change)
    {
        var field = Field(change.FieldId);
        var after = string.IsNullOrWhiteSpace(change.AfterFieldId) ? null : Field(change.AfterFieldId);
        if (after == field)
            throw FormDesignException.Invalid("A field cannot go after itself.");
        var panel = !string.IsNullOrWhiteSpace(change.PanelId)
            ? Panel(change.PanelId)
            : after != null ? PanelOfField(after) : PanelOfField(field);
        if (after != null && PanelOfField(after) != panel)
            throw FormDesignException.Invalid("after_field_id is not in that panel.");
        ((JsonArray)PanelOfField(field)["fields"]!).Remove(field);
        var fields = ArrayOf(panel, "fields");
        // No after_field_id: to the top of the panel.
        fields.Insert(after == null ? 0 : fields.IndexOf(after) + 1, field);
        return field;
    }

    // ------------------------------------------------------------------------------------------------------------ rules

    public static IEnumerable<JsonObject> LogicOf(JsonObject fieldOrPanel) =>
        (fieldOrPanel["settings"]?["logic"] as JsonArray)?.OfType<JsonObject>() ?? [];

    private static string OpOf(string stored) =>
        Conditions.FirstOrDefault(c => c.Stored == stored).Op ?? stored.ToLowerInvariant();

    /// <summary>The rules, one per target and action; its conditions are alternatives.</summary>
    public List<FormRule> Rules()
    {
        var targets = Panels.Select(p => (Node: p, Panel: true)).Concat(Fields.Select(f => (Node: f, Panel: false)));
        return targets.SelectMany(t => LogicOf(t.Node)
                .GroupBy(r => Text(r["action"]).ToLowerInvariant())
                .Select(g => new FormRule(
                    g.Select(r => new FormRuleCondition(Text(r["fieldId"]), OpOf(Text(r["condition"])), r["value"] is null ? null : Text(r["value"]))).ToList(),
                    [new FormRuleEffect(g.Key, t.Panel ? null : Id(t.Node), t.Panel ? Id(t.Node) : null)],
                    "any")))
            .ToList();
    }

    /// <summary>Replaces every show/hide/require/enable/disable rule of the form.</summary>
    private JsonObject? SetRules(List<FormRule> rules)
    {
        var logic = new Dictionary<JsonObject, JsonArray>(ReferenceEqualityComparer.Instance);
        var requireOnPanel = false;
        foreach (var rule in rules)
        {
            if (rule.When is not { Count: > 0 } || rule.Then is not { Count: > 0 })
                throw FormDesignException.Invalid("Every rule needs when and then.");
            if (rule.When.Count > 1 && !string.Equals(rule.Match, "any", StringComparison.OrdinalIgnoreCase))
                throw new FormDesignException(422, "unsupported_rule", "With several conditions a rule acts when any one of them is true: send match \"any\". \"All of them\" is not supported by form rules.");
            foreach (var effect in rule.Then)
            {
                var action = effect.Action?.Trim().ToLowerInvariant() ?? "";
                if (!Actions.Contains(action))
                    throw new FormDesignException(422, "unsupported_rule", $"A rule can {string.Join(", ", Actions)}. To set a value, use a calculated field or a default.");
                if (string.IsNullOrWhiteSpace(effect.Field) == string.IsNullOrWhiteSpace(effect.Panel))
                    throw FormDesignException.Invalid("Each \"then\" names one field or one panel.");
                var target = effect.Field != null ? Field(effect.Field) : Panel(effect.Panel);
                requireOnPanel |= action == "require" && effect.Field == null;
                if (!logic.TryGetValue(target, out var list))
                    logic[target] = list = [];
                foreach (var condition in rule.When)
                {
                    var source = Field(condition.Field);
                    if (source == target)
                        throw FormDesignException.Invalid("A rule cannot depend on the field it changes.");
                    var stored = Conditions.FirstOrDefault(c => c.Op == condition.Op?.Trim().ToLowerInvariant()).Stored
                        ?? throw FormDesignException.Invalid($"op is one of {string.Join(", ", Conditions.Select(c => c.Op))}.");
                    if (condition.Value == null && stored is not ("EMPTY" or "NOT_EMPTY"))
                        throw FormDesignException.Invalid($"The condition \"{condition.Op}\" needs a value.");
                    list.Add((JsonNode)new JsonObject
                    {
                        ["id"] = Guid.NewGuid().ToString("D"),
                        ["fieldId"] = Id(source),
                        ["condition"] = stored,
                        ["value"] = condition.Value ?? "",
                        ["action"] = action.ToUpperInvariant(),
                    });
                }
            }
        }

        if (requireOnPanel)
            throw new FormDesignException(422, "unsupported_rule", "A whole panel cannot be required; require its fields.");

        foreach (var node in Panels.Concat(Fields).ToList())
        {
            if (logic.TryGetValue(node, out var list))
                Child(node, "settings")["logic"] = list;
            else
                (node["settings"] as JsonObject)?.Remove("logic");
        }

        return null;
    }
}
