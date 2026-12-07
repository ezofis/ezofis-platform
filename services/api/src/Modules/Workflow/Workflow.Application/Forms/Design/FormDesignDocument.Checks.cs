using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace SaaSApp.Workflow.Application.Forms.Design;

public sealed partial class FormDesignDocument
{
    /// <summary>Problems of the definition itself. Lookups to other forms are checked by the service.</summary>
    public List<FormDesignIssue> Validate()
    {
        var issues = new List<FormDesignIssue>();
        var valueFields = Fields.Where(f => !FormFieldType.IsStatic(TypeOf(f))).ToList();

        if (Name.Length == 0)
            issues.Add(new FormDesignIssue("no_name", "The form has no name."));
        if (valueFields.Count == 0)
            issues.Add(new FormDesignIssue("no_fields", "The form has no field that holds a value.", Severity: IsPublished ? FormDesignIssue.Error : FormDesignIssue.Warning));
        foreach (var group in Fields.GroupBy(Id).Where(g => g.Key.Length == 0 || g.Count() > 1))
            issues.Add(new FormDesignIssue("bad_id", "Some fields have no id or share one.", group.Key));
        foreach (var group in valueFields.GroupBy(f => LabelKey(LabelOf(f))).Where(g => g.Key.Length > 0 && g.Count() > 1))
            issues.Add(new FormDesignIssue("duplicate_label", $"{group.Count()} fields are called \"{LabelOf(group.First())}\" (or nearly).", Id(group.Last()), FormDesignIssue.Warning));

        foreach (var field in Fields)
        {
            var type = TypeOf(field);
            var id = Id(field);
            var label = LabelOf(field);
            if (type is "SINGLE_SELECT" or "MULTI_SELECT" or "SINGLE_CHOICE" or "MULTIPLE_CHOICE")
            {
                if (LookupOf(field) is { } lookup)
                {
                    if (lookup.FormId.Length == 0 || lookup.Column.Length == 0)
                        issues.Add(new FormDesignIssue("lookup_incomplete", $"{label}: the lookup has no form or column.", id));
                }
                else if (OptionsOf(field).Count == 0 && string.Equals(Text(field["settings"]?["specific"]?["optionsType"]), "CUSTOM", StringComparison.OrdinalIgnoreCase))
                {
                    issues.Add(new FormDesignIssue("no_options", $"{label}: there is nothing to choose from.", id, FormDesignIssue.Warning));
                }
            }

            if (type == "CALCULATED")
            {
                var formula = FormulaOf(field);
                if (formula.Count == 0)
                    issues.Add(new FormDesignIssue("no_formula", $"{label}: there is no formula.", id, FormDesignIssue.Warning));
                foreach (var part in formula.Where(p => p.Type == "FIELD" && TryField(p.Value) == null))
                    issues.Add(new FormDesignIssue("formula_field_missing", $"{label}: the formula uses a field that is not on the form ({part.Value}).", id));
            }

            if (Decimal(Text(field["settings"]?["validation"]?["minimum"])) is { } min
                && Decimal(Text(field["settings"]?["validation"]?["maximum"])) is { } max && min > max)
                issues.Add(new FormDesignIssue("min_over_max", $"{label}: the minimum is greater than the maximum.", id));

            var pattern = Text(field["settings"]?["validation"]?["customRegex"]);
            if (pattern.Length > 0 && !IsRegex(pattern))
                issues.Add(new FormDesignIssue("bad_pattern", $"{label}: the pattern is not a valid regular expression.", id));
        }

        foreach (var node in Panels.Concat(Fields))
        {
            var logic = LogicOf(node).ToList();
            if (logic.Any(r => TryField(Text(r["fieldId"])) == null))
                issues.Add(new FormDesignIssue("rule_field_missing", "A rule depends on a field that is not on the form.", Id(node)));
            var actions = logic.Select(r => Text(r["action"])).ToHashSet();
            if ((actions.Contains("SHOW") && actions.Contains("HIDE")) || (actions.Contains("ENABLE") && actions.Contains("DISABLE")))
                issues.Add(new FormDesignIssue("conflicting_rules", "Opposite rules on the same target: only show (or enable) counts.", Id(node), FormDesignIssue.Warning));
        }

        return issues;
    }

    private static decimal? Decimal(string? text) =>
        decimal.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var n) ? n : null;

    private static bool IsRegex(string pattern)
    {
        try
        {
            _ = new Regex(pattern, RegexOptions.None, TimeSpan.FromMilliseconds(200));
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    // ---------------------------------------------------------------------------------------------------------- preview

    /// <summary>
    /// What a person filling in the form would get for these values (keys: field id or label): computed fields, which fields
    /// show, which are required, and the errors. A server-side reading of the same settings; the app's screen stays the authority.
    /// </summary>
    public JsonObject Preview(IReadOnlyDictionary<string, JsonElement> values)
    {
        var errors = new JsonArray();
        var computed = new JsonObject();
        var entered = new Dictionary<string, string>();
        void Error(JsonObject field, string text) =>
            errors.Add((JsonNode)new JsonObject { ["field"] = LabelOf(field), ["field_id"] = Id(field), ["text"] = text });

        foreach (var (key, value) in values)
        {
            if (TryField(key) is { } field)
                entered[Id(field)] = AsText(value);
            else
                errors.Add((JsonNode)new JsonObject { ["field"] = key, ["text"] = "No field with this id or label." });
        }

        foreach (var field in Fields.Where(f => !entered.ContainsKey(Id(f))))
        {
            var fallback = Text(field["settings"]?["specific"]?["defaultValue"]);
            if (fallback.Length > 0 && FormFieldType.Find(TypeOf(field))?.Settings.Contains("default") == true)
                entered[Id(field)] = fallback;
        }

        // Calculated fields may feed each other: repeat until nothing changes.
        var calculated = Fields.Where(f => TypeOf(f) == "CALCULATED").ToList();
        for (var pass = 0; pass < calculated.Count; pass++)
        {
            foreach (var field in calculated)
            {
                var formula = FormulaOf(field);
                if (formula.Count > 0 && FormFormula.TryEvaluate(formula, id => Decimal(entered.GetValueOrDefault(id)), out var result))
                {
                    entered[Id(field)] = result.ToString("0.##########", CultureInfo.InvariantCulture);
                    computed[LabelOf(field)] = result;
                }
            }
        }

        var visible = new JsonArray();
        var required = new JsonArray();
        foreach (var panel in Panels)
        {
            var panelState = Combine(panel, entered);
            foreach (var field in FieldsOf(panel))
            {
                var state = Combine(field, entered);
                var shown = panelState.Visible != false
                    && (state.Visible ?? Text(field["settings"]?["general"]?["visibility"]) != "HIDDEN");
                if (!shown)
                    continue;
                visible.Add((JsonNode)JsonValue.Create(LabelOf(field)));
                var type = TypeOf(field);
                if (FormFieldType.IsStatic(type) || type == "CALCULATED")
                    continue;
                var value = entered.GetValueOrDefault(Id(field), "");
                var isRequired = IsRequired(field) || state.Required;
                if (isRequired)
                    required.Add((JsonNode)JsonValue.Create(LabelOf(field)));
                if (value.Length == 0)
                {
                    if (isRequired)
                        Error(field, "Required.");
                    continue;
                }

                CheckValue(field, type, value, text => Error(field, text));
            }
        }

        return new JsonObject
        {
            ["errors"] = errors,
            ["computed"] = computed,
            ["visible_fields"] = visible,
            ["required_fields"] = required,
        };
    }

    private void CheckValue(JsonObject field, string type, string value, Action<string> error)
    {
        var validation = field["settings"]?["validation"];
        var min = Decimal(Text(validation?["minimum"]));
        var max = Decimal(Text(validation?["maximum"]));
        if (type is "NUMBER" or "CURRENCY_AMOUNT")
        {
            if (Decimal(value) is not { } number)
                error("Not a number.");
            else if (number < min)
                error($"Must be at least {min}.");
            else if (number > max)
                error($"Must be at most {max}.");
        }
        else if (type == "SHORT_TEXT")
        {
            if (value.Length < min)
                error($"At least {min} characters.");
            else if (max > 0 && value.Length > max)
                error($"At most {max} characters.");
        }
        else if (type == "EMAIL" && !Regex.IsMatch(value, @"^[^@\s]+@[^@\s]+\.[^@\s]+$", RegexOptions.None, TimeSpan.FromMilliseconds(200)))
        {
            error("Not an email address.");
        }
        else if (type is "SINGLE_SELECT" or "SINGLE_CHOICE" && LookupOf(field) == null)
        {
            var options = OptionsOf(field);
            if (options.Count > 0 && !options.Contains(value, StringComparer.OrdinalIgnoreCase))
                error($"Not one of the choices: {string.Join(", ", options)}.");
        }

        var pattern = Text(validation?["customRegex"]);
        if (pattern.Length > 0 && IsRegex(pattern))
        {
            try
            {
                if (!Regex.IsMatch(value, pattern, RegexOptions.None, TimeSpan.FromMilliseconds(200)))
                    error("Does not match the required pattern.");
            }
            catch (RegexMatchTimeoutException)
            {
                error("The pattern takes too long to check.");
            }
        }
    }

    private static string AsText(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.String => value.GetString() ?? "",
        JsonValueKind.Null or JsonValueKind.Undefined => "",
        JsonValueKind.True => "Yes",
        JsonValueKind.False => "No",
        _ => value.GetRawText(),
    };

    /// <summary>Same combination as the app's rule engine: any condition of an action is enough; show wins over hide.</summary>
    private static (bool? Visible, bool Required) Combine(JsonObject node, Dictionary<string, string> values)
    {
        var logic = LogicOf(node).ToList();
        bool? Any(string action)
        {
            var list = logic.Where(r => Text(r["action"]) == action).ToList();
            return list.Count == 0 ? null : list.Any(r => Met(r, values));
        }

        return (Any("SHOW") ?? !Any("HIDE"), Any("REQUIRE") == true);
    }

    private static bool Met(JsonObject rule, Dictionary<string, string> values)
    {
        var actual = values.GetValueOrDefault(Text(rule["fieldId"]), "").Trim();
        var wanted = Text(rule["value"]).Trim();
        var compare = Decimal(actual) is { } a && Decimal(wanted) is { } b
            ? a.CompareTo(b)
            : string.Compare(actual, wanted, StringComparison.OrdinalIgnoreCase);
        return Text(rule["condition"]) switch
        {
            "IS" => compare == 0,
            "IS_NOT" => compare != 0,
            "CONTAINS" => actual.Contains(wanted, StringComparison.OrdinalIgnoreCase),
            "NOT_CONTAINS" => !actual.Contains(wanted, StringComparison.OrdinalIgnoreCase),
            "EMPTY" => actual.Length == 0,
            "NOT_EMPTY" => actual.Length > 0,
            "GT" => actual.Length > 0 && compare > 0,
            "LT" => actual.Length > 0 && compare < 0,
            _ => false,
        };
    }

    // --------------------------------------------------------------------------------------------------------- describe

    /// <summary>The plain model of <c>GET …/design</c>.</summary>
    public JsonArray DescribePanels()
    {
        var rules = Rules();
        return new JsonArray(Panels.Select(panel => (JsonNode)new JsonObject
        {
            ["panel_id"] = Id(panel),
            ["title"] = Text(panel["settings"]?["title"]),
            ["fields"] = new JsonArray(FieldsOf(panel).Select(f => (JsonNode)Describe(f, rules)).ToArray()),
        }).ToArray());
    }

    public JsonObject DescribePanel(JsonObject panel) => new()
    {
        ["panel_id"] = Id(panel),
        ["title"] = Text(panel["settings"]?["title"]),
        ["fields"] = new JsonArray(FieldsOf(panel).Select(f => (JsonNode)Describe(f)).ToArray()),
    };

    public JsonObject Describe(JsonObject field, List<FormRule>? rules = null)
    {
        var general = field["settings"]?["general"];
        var specific = field["settings"]?["specific"];
        var validation = field["settings"]?["validation"];
        var type = TypeOf(field);
        var settings = new JsonObject();
        void Put(string key, string value)
        {
            if (value.Length > 0)
                settings[key] = value;
        }

        Put("placeholder", Text(general?["placeholder"]));
        Put("help", Text(general?["tooltip"]));
        settings["width"] = Text(general?["size"]) == "col-12" ? "full" : "half";
        var visibility = Text(general?["visibility"]);
        if (visibility == "READ_ONLY") settings["read_only"] = true;
        if (visibility == "HIDDEN") settings["hidden"] = true;
        Put("default", Text(specific?["defaultValue"]));
        if (FormFieldType.Find(type)?.CanBeLookup == true)
        {
            if (LookupOf(field) is { } lookup)
                settings["lookup"] = new JsonObject { ["form_id"] = lookup.FormId, ["column"] = lookup.Column };
            else
                settings["options"] = new JsonArray(OptionsOf(field).Select(o => (JsonNode)JsonValue.Create(o)).ToArray());
        }

        Put("min", Text(validation?["minimum"]));
        Put("max", Text(validation?["maximum"]));
        Put("pattern", Text(validation?["customRegex"]));
        Put("text", Text(specific?["textContent"]));
        var formula = FormulaOf(field);
        if (formula.Count > 0)
            settings["formula"] = FormFormula.Format(formula, id => TryField(id) is { } f ? LabelOf(f) : id);
        if (specific?["tableColumns"] is JsonArray columns && type is "TABLE" or "DYNAMIC_TABLE")
            settings["columns"] = new JsonArray(columns.OfType<JsonObject>().Select(c => (JsonNode)new JsonObject
            {
                ["column_id"] = Id(c),
                ["label"] = LabelOf(c),
                ["type"] = TypeOf(c),
            }).ToArray());

        var id = Id(field);
        return new JsonObject
        {
            ["field_id"] = id,
            ["label"] = LabelOf(field),
            ["type"] = type,
            ["required"] = IsRequired(field),
            ["settings"] = settings,
            ["rules"] = JsonSerializer.SerializeToNode((rules ?? Rules()).Where(r => r.Then![0].Field == id).ToList()),
        };
    }
}
