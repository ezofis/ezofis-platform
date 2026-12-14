using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Agent Builder P4-5. Derives the output schema a form asks for, and dry-runs the mapper on a past output. Reads the form only:
/// nothing is written and no number is taken from a number series. The pure parts are static for tests.
/// </summary>
public sealed class AgentMappingEditor : IAgentMappingEditor
{
    private readonly IAgentFormStore _store;

    public AgentMappingEditor(IAgentFormStore store) => _store = store;

    public async Task<AgentFormSchema> DeriveFormSchemaAsync(string formId, CancellationToken cancellationToken = default) =>
        DeriveSchema(formId, string.IsNullOrWhiteSpace(formId) ? [] : await _store.LoadControlsAsync(formId, cancellationToken));

    public async Task<AgentMappingPreview> PreviewAsync(AgentMappingPreviewRequest request, CancellationToken cancellationToken = default)
    {
        var form = request.Settings.Form;
        var controls = form is null || string.IsNullOrWhiteSpace(form.FormId)
            ? []
            : await _store.LoadControlsAsync(form.FormId, cancellationToken);
        return Preview(request.Settings, request.Output, controls);
    }

    // ------------------------------------------------------------------------------------------------ derive

    public static readonly IReadOnlyList<AgentOnlyField> AgentOnly =
    [
        new("confidence", "Confidence", "number", "How sure the agent is, from 0 to 1."),
        new("insight", "Insight", "text", "A short note from the agent about the result."),
        new("summary", "Summary", "text", "The agent's summary of what it did."),
        new("status", "Status", "text", "Whether the run succeeded or needs review."),
        new("outcome", "Outcome", "text", "The result the workflow routes on."),
        new("finished_at", "Finished at", "date", "When this step finished (UTC), for a \"… Completed\" date/time field."),
    ];

    /// <summary>text | number | date | choice | multi_choice | yes_no | file | table | other.</summary>
    public static string ValueTypeOf(string? type)
    {
        var t = (type ?? string.Empty).ToUpperInvariant();
        if (AgentFormText.IsTable(t)) return "table";
        if (AgentFormText.IsCalculated(t)) return "number";
        if (t.Contains("MULTI", StringComparison.Ordinal) || t.Contains("CHECKBOX", StringComparison.Ordinal)) return "multi_choice";
        if (AgentFormText.IsSingleSelect(t) || t.Contains("SELECT", StringComparison.Ordinal) || t.Contains("RADIO", StringComparison.Ordinal)) return "choice";
        if (t.Contains("DATE", StringComparison.Ordinal) || t.Contains("TIME", StringComparison.Ordinal)) return "date";
        if (t.Contains("NUMBER", StringComparison.Ordinal) || t.Contains("CURRENCY", StringComparison.Ordinal) || t.Contains("DECIMAL", StringComparison.Ordinal)
            || t.Contains("INTEGER", StringComparison.Ordinal) || t.Contains("AMOUNT", StringComparison.Ordinal)) return "number";
        if (t.Contains("TOGGLE", StringComparison.Ordinal) || t.Contains("SWITCH", StringComparison.Ordinal) || t.Contains("BOOLEAN", StringComparison.Ordinal)) return "yes_no";
        if (t.Contains("FILE", StringComparison.Ordinal) || t.Contains("SIGNATURE", StringComparison.Ordinal) || t.Contains("IMAGE", StringComparison.Ordinal)) return "file";
        return "text";
    }

    private static string SourceOf(AgentFormControl c, string valueType) =>
        c.Options is { Count: > 0 } ? "list"
        : c.OptionsExternal && valueType is "choice" or "multi_choice" ? "external"
        : "none";

    public static AgentFormSchema DeriveSchema(string formId, IReadOnlyList<AgentFormControl> controls)
    {
        var fields = new List<AgentFormSchemaField>();
        foreach (var c in AgentFormText.TopLevel(controls))
        {
            var valueType = ValueTypeOf(c.Type);
            var computed = AgentFormText.IsCalculated(c.Type);
            if (valueType == "table")
            {
                var columns = AgentFormText.Children(controls, c).Select(ch =>
                {
                    var vt = ValueTypeOf(ch.Type);
                    return new AgentFormSchemaColumn(ch.JsonId, ch.Label, ch.Type, vt, AgentFormText.IsCalculated(ch.Type),
                        ch.Options is { Count: > 0 } ? ch.Options : null, SourceOf(ch, vt));
                }).ToList();
                fields.Add(new AgentFormSchemaField(c.JsonId, c.Label, c.Type, "table", "table", c.Required, computed, null, "none", columns));
            }
            else
            {
                fields.Add(new AgentFormSchemaField(c.JsonId, c.Label, c.Type, valueType, "field", c.Required, computed,
                    c.Options is { Count: > 0 } ? c.Options : null, SourceOf(c, valueType), null));
            }
        }

        return new AgentFormSchema(formId, fields, AgentOnly, ToJsonSchema(fields));
    }

    private static JsonElement ToJsonSchema(IReadOnlyList<AgentFormSchemaField> fields)
    {
        var props = new JsonObject();
        var required = new JsonArray();
        foreach (var f in fields)
        {
            var node = f.Kind == "table" ? TableSchema(f) : ScalarSchema(f.ValueType, f.Options);
            node["title"] = f.Label;
            if (f.Computed) node["x-computed"] = true;
            props[f.ControlJsonId] = node;
            if (f.Required && !f.Computed) required.Add(f.ControlJsonId);
        }

        var root = new JsonObject { ["type"] = "object", ["properties"] = props };
        if (required.Count > 0) root["required"] = required;
        using var doc = JsonDocument.Parse(root.ToJsonString());
        return doc.RootElement.Clone();
    }

    private static JsonObject ScalarSchema(string valueType, IReadOnlyList<string>? options)
    {
        var node = new JsonObject();
        switch (valueType)
        {
            case "number": node["type"] = "number"; break;
            case "yes_no": node["type"] = "boolean"; break;
            case "multi_choice":
                node["type"] = "array";
                node["items"] = new JsonObject { ["type"] = "string" };
                break;
            default:
                node["type"] = "string";
                if (valueType == "date") node["format"] = "date";
                break;
        }

        if (options is { Count: > 0 })
        {
            var list = new JsonArray(options.Select(o => (JsonNode?)JsonValue.Create(o)).ToArray());
            if (valueType == "multi_choice") ((JsonObject)node["items"]!)["enum"] = list;
            else node["enum"] = list;
        }

        return node;
    }

    private static JsonObject TableSchema(AgentFormSchemaField f)
    {
        var cols = new JsonObject();
        foreach (var c in f.Columns ?? [])
        {
            var col = ScalarSchema(c.ValueType, c.Options);
            col["title"] = c.Label;
            if (c.Computed) col["x-computed"] = true;
            cols[c.ColumnJsonId] = col;
        }

        return new JsonObject { ["type"] = "array", ["items"] = new JsonObject { ["type"] = "object", ["properties"] = cols } };
    }

    // ------------------------------------------------------------------------------------------------ preview

    public static AgentMappingPreview Preview(AgentNodeSettings settings, JsonElement output, IReadOnlyList<AgentFormControl> controls)
    {
        var form = settings.Form;
        if (form is null)
            return new AgentMappingPreview([], []);

        // The same code path as the real write: values are produced by the mapper core against an empty ticket.
        var mapped = AgentMapperCore.Map(form, output, controls, new HashSet<string>(StringComparer.OrdinalIgnoreCase), isRerun: false);
        var protectedIds = new HashSet<string>(form.ProtectedFields ?? [], StringComparer.OrdinalIgnoreCase);
        var skipCalculated = form.SkipCalculated ?? true;
        var rows = new List<AgentMappingPreviewRow>();

        foreach (var entry in form.Mapping)
        {
            var control = AgentMapperCore.FindControl(controls, entry.ControlJsonId);
            var warning = mapped.Warnings.FirstOrDefault(w => w.Path == entry.Path || w.Path.StartsWith(entry.Path + ".", StringComparison.Ordinal) || w.Path.StartsWith(entry.Path + "[", StringComparison.Ordinal));
            if (control is null)
            {
                rows.Add(new(entry.Path, entry.ControlJsonId, entry.ControlJsonId, entry.Kind, "unknown_control", null, Plain(warning?.Message) ?? "The form has no such control.", null, null, null));
                continue;
            }

            var isProtected = protectedIds.Contains(control.JsonId);
            var note = isProtected ? "Protected: kept if the request already has a value." : null;
            if (skipCalculated && AgentFormText.IsCalculated(control.Type))
            {
                rows.Add(new(entry.Path, control.JsonId, control.Label, entry.Kind, "calculated", null, null, "The form calculates this field; the agent does not write it.", null, null));
                continue;
            }

            if (!AgentOutputPath.TryGet(output, entry.Path, out var value) || value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            {
                rows.Add(new(entry.Path, control.JsonId, control.Label, entry.Kind, "no_value", null, null, "The agent gave no value for this.", null, null));
                continue;
            }

            if (!mapped.FormData.TryGetValue(control.JsonId, out var written))
            {
                rows.Add(new(entry.Path, control.JsonId, control.Label, entry.Kind, "not_written", null, Plain(warning?.Message) ?? "Nothing would be written.", note, null, null));
                continue;
            }

            if (AgentFormText.IsTable(control.Type))
            {
                var (cols, grid) = Grid(written, controls, control);
                rows.Add(new(entry.Path, control.JsonId, control.Label, "table", "written", $"{grid.Count} row(s)", Plain(warning?.Message), note, cols, grid));
            }
            else
            {
                rows.Add(new(entry.Path, control.JsonId, control.Label, entry.Kind, "written", written, Plain(warning?.Message), note, null, null));
            }
        }

        AddNumberSeries(form, output, controls, rows);
        var rest = mapped.Warnings.Select(w => w with { Message = Plain(w.Message) ?? w.Message }).ToList();
        return new AgentMappingPreview(rows, rest);
    }

    private static void AddNumberSeries(AgentNodeForm form, JsonElement output, IReadOnlyList<AgentFormControl> controls, List<AgentMappingPreviewRow> rows)
    {
        var series = form.NumberSeries;
        if (series is null || string.IsNullOrWhiteSpace(series.ControlJsonId))
            return;
        var control = AgentMapperCore.FindControl(controls, series.ControlJsonId);
        rows.Add(new("(number series)", series.ControlJsonId, control?.Label ?? series.ControlJsonId, "number_series",
            control is null ? "unknown_control" : "written", $"Next number of '{series.Name}'", null,
            "Taken when the agent first runs on a request. Not taken in this preview.", null, null));
        foreach (var d in series.Derived ?? [])
        {
            var dc = AgentMapperCore.FindControl(controls, d.ControlJsonId);
            var met = AgentMapperCore.WhenMet(output, d.WhenPath, d.WhenEquals);
            rows.Add(new("(derived number)", d.ControlJsonId, dc?.Label ?? d.ControlJsonId, "derived_number",
                dc is null ? "unknown_control" : met ? "written" : "no_value",
                met ? $"<series number>-{d.Suffix.Trim()}" : null, null,
                met ? null : "The condition is not met, so this control is left alone.", null, null));
        }
    }

    private static (IReadOnlyList<string> Columns, IReadOnlyList<IReadOnlyList<string>> Rows) Grid(string json, IReadOnlyList<AgentFormControl> controls, AgentFormControl table)
    {
        var children = AgentFormText.Children(controls, table);
        var cols = children.Select(c => c.Label).ToList();
        var grid = new List<IReadOnlyList<string>>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind == JsonValueKind.Array)
            {
                foreach (var row in doc.RootElement.EnumerateArray().Take(50))
                {
                    if (row.ValueKind != JsonValueKind.Object) continue;
                    grid.Add(children.Select(c => row.TryGetProperty(c.JsonId, out var v) ? v.ValueKind == JsonValueKind.String ? v.GetString() ?? string.Empty : v.GetRawText() : string.Empty).ToList());
                }
            }
        }
        catch (JsonException)
        {
        }

        return (cols, grid);
    }

    /// <summary>Warnings carry a <c>[code]</c> prefix for code; the person sees the sentence only.</summary>
    private static string? Plain(string? message)
    {
        if (message is null) return null;
        if (message.Length > 2 && message[0] == '[')
        {
            var end = message.IndexOf(']');
            if (end > 1) return message[(end + 1)..].TrimStart();
        }

        return message;
    }
}
