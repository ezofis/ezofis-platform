using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Agent Builder P2-C. Editor helpers: auto-map an output schema to form controls by normalised name (pattern: OcrToFormDataMapper)
/// and validate a node's mapping. Pure code.
/// </summary>
public static class AgentMappingSuggest
{
    public const string UnmappedRequiredField = "unmapped_required_field";
    public const string UnknownControl = "unknown_control";
    public const string UnknownOutputPath = "unknown_output_path";
    // Codes added by P2-C (not in the P2-0 list): the editor shows them like the others.
    public const string DuplicateControl = "duplicate_control";
    public const string CalculatedControlSkipped = "calculated_control_skipped";
    public const string TypeMismatch = "type_mismatch";
    // Added by P4-5.
    public const string OptionNotOnForm = "option_not_on_form";
    public const string UnknownProtectedField = "unknown_protected_field";

    public static AgentMappingSuggestion Suggest(IReadOnlyList<AgentFormControl> controls, JsonElement outputSchema)
    {
        var top = AgentFormText.TopLevel(controls);
        var used = new HashSet<int>();
        var mapping = new List<AgentMappingEntry>();
        var unmappedPaths = new List<string>();

        foreach (var (name, prop) in SchemaProperties(outputSchema))
        {
            var keys = NameKeys(name, prop);
            var isObjectArray = IsObjectArray(prop, out var itemSchema);
            var control = top.FirstOrDefault(c => !used.Contains(c.Id) && !AgentFormText.IsCalculated(c.Type)
                && MatchKeys(c).Overlaps(keys) && (!isObjectArray || AgentFormText.IsTable(c.Type)));
            if (control is null)
            {
                unmappedPaths.Add(name);
                continue;
            }

            used.Add(control.Id);
            if (AgentFormText.IsTable(control.Type))
            {
                var columns = new List<AgentMappingColumn>();
                if (isObjectArray)
                {
                    var children = AgentFormText.Children(controls, control);
                    var usedCols = new HashSet<int>();
                    foreach (var (colName, colProp) in SchemaProperties(itemSchema))
                    {
                        var colKeys = NameKeys(colName, colProp);
                        var child = children.FirstOrDefault(c => !usedCols.Contains(c.Id) && MatchKeys(c).Overlaps(colKeys));
                        if (child is null)
                            continue;
                        usedCols.Add(child.Id);
                        columns.Add(new AgentMappingColumn { Path = colName, ColumnJsonId = child.JsonId });
                    }
                }

                mapping.Add(new AgentMappingEntry { Path = name, Kind = "table", ControlJsonId = control.JsonId, Columns = columns });
            }
            else
            {
                mapping.Add(new AgentMappingEntry { Path = name, Kind = "field", ControlJsonId = control.JsonId });
            }
        }

        var unmappedControls = top
            .Where(c => !used.Contains(c.Id) && !AgentFormText.IsCalculated(c.Type))
            .Select(c => new AgentFormControlInfo(c.JsonId, c.Label, c.Type, c.Required, false, c.Options))
            .ToList();
        return new AgentMappingSuggestion(mapping, unmappedPaths, unmappedControls);
    }

    public static IReadOnlyList<AgentMappingIssue> Validate(AgentNodeSettings settings, IReadOnlyList<AgentFormControl> controls, JsonElement outputSchema)
    {
        var issues = new List<AgentMappingIssue>();
        var form = settings.Form;
        if (form is null)
            return issues;

        var mapped = new HashSet<int>();
        var skipCalculated = form.SkipCalculated ?? true;
        for (var i = 0; i < form.Mapping.Count; i++)
        {
            var entry = form.Mapping[i];
            var at = $"form.mapping[{i}]";
            var control = AgentMapperCore.FindControl(controls, entry.ControlJsonId);
            if (control is null)
            {
                issues.Add(new AgentMappingIssue("error", UnknownControl, at, $"The form has no control '{entry.ControlJsonId}'."));
            }
            else
            {
                if (!mapped.Add(control.Id))
                    issues.Add(new AgentMappingIssue("warning", DuplicateControl, at, $"'{control.Label}' is mapped more than once; the last mapping wins."));
                if (skipCalculated && AgentFormText.IsCalculated(control.Type))
                    issues.Add(new AgentMappingIssue("warning", CalculatedControlSkipped, at, $"'{control.Label}' is calculated and will not be written."));
                var isTable = AgentFormText.IsTable(control.Type);
                if (string.Equals(entry.Kind, "table", StringComparison.OrdinalIgnoreCase) && !isTable)
                    issues.Add(new AgentMappingIssue("error", TypeMismatch, at, $"'{control.Label}' is not a table control."));
                else if (isTable && !string.Equals(entry.Kind, "table", StringComparison.OrdinalIgnoreCase))
                    issues.Add(new AgentMappingIssue("error", TypeMismatch, at, $"'{control.Label}' is a table; map it as a table."));

                if (!isTable && !AgentFormText.IsCalculated(control.Type) && outputSchema.ValueKind == JsonValueKind.Object
                    && TrySchemaAt(outputSchema, entry.Path, out var outNode))
                    ValueFit(entry, control, outNode, at, issues);

                if (isTable && entry.Columns is { Count: > 0 })
                {
                    var children = AgentFormText.Children(controls, control);
                    for (var c = 0; c < entry.Columns.Count; c++)
                    {
                        var col = entry.Columns[c];
                        if (!children.Any(x => string.Equals(x.JsonId, col.ColumnJsonId, StringComparison.OrdinalIgnoreCase)))
                            issues.Add(new AgentMappingIssue("error", UnknownControl, $"{at}.columns[{c}]", $"'{control.Label}' has no column '{col.ColumnJsonId}'."));
                    }
                }
            }

            if (outputSchema.ValueKind == JsonValueKind.Object)
            {
                if (!SchemaHasPath(outputSchema, entry.Path))
                    issues.Add(new AgentMappingIssue("error", UnknownOutputPath, at, $"The agent's output schema has no '{entry.Path}'."));
                else if (entry.Columns is { Count: > 0 } && TrySchemaAt(outputSchema, entry.Path, out var arr) && IsObjectArray(arr, out var items))
                {
                    for (var c = 0; c < entry.Columns.Count; c++)
                    {
                        if (!SchemaHasPath(items, entry.Columns[c].Path))
                            issues.Add(new AgentMappingIssue("error", UnknownOutputPath, $"{at}.columns[{c}]", $"The agent's output schema has no '{entry.Path}.{entry.Columns[c].Path}'."));
                    }
                }
            }
        }

        foreach (var id in form.ProtectedFields ?? [])
        {
            if (AgentMapperCore.FindControl(controls, id) is null)
                issues.Add(new AgentMappingIssue("warning", UnknownProtectedField, "form.protectedFields", $"The protected field '{id}' is not on the form."));
        }

        var seriesControl = AgentMapperCore.FindControl(controls, form.NumberSeries?.ControlJsonId);
        if (seriesControl is not null)
            mapped.Add(seriesControl.Id);
        else if (form.NumberSeries is not null)
            issues.Add(new AgentMappingIssue("error", UnknownControl, "form.numberSeries", $"The form has no control '{form.NumberSeries.ControlJsonId}'."));

        var derivedList = form.NumberSeries?.Derived ?? [];
        for (var d = 0; d < derivedList.Count; d++)
        {
            var derived = derivedList[d];
            var at = $"form.numberSeries.derived[{d}]";
            var control = AgentMapperCore.FindControl(controls, derived.ControlJsonId);
            if (control is null)
                issues.Add(new AgentMappingIssue("error", UnknownControl, at, $"The form has no control '{derived.ControlJsonId}'."));
            else
                mapped.Add(control.Id);
            if (outputSchema.ValueKind == JsonValueKind.Object && !SchemaHasPath(outputSchema, derived.WhenPath))
                issues.Add(new AgentMappingIssue("error", UnknownOutputPath, at, $"The agent's output schema has no '{derived.WhenPath}'."));
        }

        foreach (var control in AgentFormText.TopLevel(controls))
        {
            if (control.Required && !AgentFormText.IsCalculated(control.Type) && !mapped.Contains(control.Id))
                issues.Add(new AgentMappingIssue("warning", UnmappedRequiredField, "form.mapping", $"Required field '{control.Label}' is not mapped; it stays empty unless a person fills it."));
        }

        return issues;
    }

    /// <summary>Does what the agent gives fit the control? Warnings only: the mapper converts what it can and never writes an invalid option.</summary>
    private static void ValueFit(AgentMappingEntry entry, AgentFormControl control, JsonElement outNode, string at, List<AgentMappingIssue> issues)
    {
        var valueType = AgentMappingEditor.ValueTypeOf(control.Type);
        var outType = outNode.ValueKind == JsonValueKind.Object && outNode.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null;
        if (outType is null)
            return;
        var isArray = outType == "array";
        var isObject = outType == "object";
        string? problem = valueType switch
        {
            "number" when outType == "string" => $"'{control.Label}' expects a number, but the agent gives text.",
            "number" when isArray || isObject => $"'{control.Label}' expects a number, but the agent gives a list or group.",
            "date" when outType != "string" => $"'{control.Label}' expects a date, but the agent gives a {outType}.",
            "yes_no" when outType != "boolean" => $"'{control.Label}' expects yes or no, but the agent gives a {outType}.",
            "choice" when isArray || isObject => $"'{control.Label}' is a single choice, but the agent gives a list or group.",
            "text" when isObject => $"'{control.Label}' is a text field, but the agent gives a group of fields.",
            _ => null,
        };
        if (problem is not null)
            issues.Add(new AgentMappingIssue("warning", TypeMismatch, at, problem));

        if (valueType == "choice" && control.Options is { Count: > 0 }
            && outNode.TryGetProperty("enum", out var values) && values.ValueKind == JsonValueKind.Array)
        {
            var missing = values.EnumerateArray().Where(v => v.ValueKind == JsonValueKind.String).Select(v => v.GetString()!)
                .Where(v => !control.Options.Any(o => string.Equals(o.Trim(), v.Trim(), StringComparison.OrdinalIgnoreCase))).Take(5).ToList();
            if (missing.Count > 0)
                issues.Add(new AgentMappingIssue("warning", OptionNotOnForm, at, $"The agent can give {string.Join(", ", missing)}, which '{control.Label}' does not offer. Those would not be written."));
        }
    }

    private static HashSet<string> MatchKeys(AgentFormControl control)
    {
        var keys = new HashSet<string>
        {
            AgentFormText.Normalize(control.Label), AgentFormText.Normalize(control.Name), AgentFormText.Normalize(control.JsonId),
        };
        keys.Remove(string.Empty);
        return keys;
    }

    private static HashSet<string> NameKeys(string name, JsonElement schema)
    {
        var keys = new HashSet<string> { AgentFormText.Normalize(name) };
        if (schema.ValueKind == JsonValueKind.Object
            && schema.TryGetProperty("x-display", out var display) && display.ValueKind == JsonValueKind.Object
            && display.TryGetProperty("label", out var label) && label.ValueKind == JsonValueKind.String)
            keys.Add(AgentFormText.Normalize(label.GetString()));
        keys.Remove(string.Empty);
        return keys;
    }

    private static IEnumerable<(string Name, JsonElement Schema)> SchemaProperties(JsonElement schema)
    {
        if (schema.ValueKind == JsonValueKind.Object
            && schema.TryGetProperty("properties", out var props) && props.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in props.EnumerateObject())
                yield return (p.Name, p.Value);
        }
    }

    private static bool IsObjectArray(JsonElement schema, out JsonElement items)
    {
        items = default;
        if (schema.ValueKind == JsonValueKind.Object
            && schema.TryGetProperty("type", out var type) && type.ValueKind == JsonValueKind.String && type.GetString() == "array"
            && schema.TryGetProperty("items", out items) && items.ValueKind == JsonValueKind.Object
            && items.TryGetProperty("type", out var itemType) && itemType.ValueKind == JsonValueKind.String && itemType.GetString() == "object")
            return true;
        return false;
    }

    private static bool SchemaHasPath(JsonElement schema, string path) => TrySchemaAt(schema, path, out _);

    /// <summary>Walks <c>a.b[0].c</c> through properties / items.</summary>
    private static bool TrySchemaAt(JsonElement schema, string path, out JsonElement found)
    {
        found = schema;
        if (string.IsNullOrWhiteSpace(path))
            return false;
        var current = schema;
        foreach (var segment in path.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = segment;
            var arrays = 0;
            var bracket = segment.IndexOf('[');
            if (bracket >= 0)
            {
                name = segment[..bracket];
                arrays = segment.Count(ch => ch == '[');
            }

            if (name.Length > 0)
            {
                if (current.ValueKind != JsonValueKind.Object
                    || !current.TryGetProperty("properties", out var props) || props.ValueKind != JsonValueKind.Object
                    || !props.TryGetProperty(name, out current))
                    return false;
            }

            for (var a = 0; a < arrays; a++)
            {
                if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty("items", out current))
                    return false;
            }
        }

        found = current;
        return true;
    }
}
