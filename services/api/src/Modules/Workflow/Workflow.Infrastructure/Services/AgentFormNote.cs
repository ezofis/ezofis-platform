using System.Text;
using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The form note: a ticket that came in through a form (no email) gives its agents the filled form answers as one extra input file,
/// <see cref="FileName"/>, built for the run only and never saved on the ticket. The agents read it like any text document, so no agent
/// needs to know about forms. Pure code, no I/O; generic for every form (no field names here).
/// </summary>
public static class AgentFormNote
{
    public const string FileName = "Form.md";

    /// <summary>Controls that hold no typed answer (files, pictures, signatures, layout text).</summary>
    private static readonly HashSet<string> NonAnswerTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "FILE", "FILE_UPLOAD", "IMAGE", "IMAGE_UPLOAD", "SIGNATURE", "LABEL", "PARAGRAPH", "DIVIDER",
    };

    /// <summary>True when the ticket carries an email (.eml): then the email is the request and no form note is made.</summary>
    public static bool HasEmail(IEnumerable<AgentInputFile> files) =>
        files.Any(f => f.Name?.Trim().EndsWith(".eml", StringComparison.OrdinalIgnoreCase) == true);

    /// <summary>Every control an agent step writes (output mapping, number series and derived numbers), across all agent nodes.</summary>
    public static HashSet<string> AgentWrittenControls(IEnumerable<AgentNodeSettings> nodes)
    {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var form in nodes.Select(n => n.Form).OfType<AgentNodeForm>())
        {
            foreach (var entry in form.Mapping ?? [])
                Add(ids, entry.ControlJsonId);
            Add(ids, form.NumberSeries?.ControlJsonId);
            foreach (var derived in form.NumberSeries?.Derived ?? [])
                Add(ids, derived.ControlJsonId);
        }

        return ids;
    }

    /// <summary>
    /// The answers a person typed, in form order: no calculated, file or layout control, no control an agent writes, and no empty or
    /// default-zero value. A table becomes one answer with a line per row (<see cref="TableText"/>); its columns follow the same rules.
    /// </summary>
    public static IReadOnlyList<AgentFormAnswer> Answers(
        IReadOnlyList<AgentFormControl> controls,
        IReadOnlyDictionary<string, string> values,
        IReadOnlySet<string> agentWritten)
    {
        var answers = new List<AgentFormAnswer>();
        foreach (var control in AgentFormText.TopLevel(controls).OrderBy(c => c.Id))
        {
            if (AgentFormText.IsCalculated(control.Type) || NonAnswerTypes.Contains(control.Type)
                || agentWritten.Contains(control.JsonId)
                || !values.TryGetValue(control.JsonId, out var raw))
                continue;
            var text = AgentFormText.IsTable(control.Type)
                ? TableText(AgentFormText.Children(controls, control), raw)
                : ValueText(raw);
            if (AgentFormText.IsEmptyFormValue(text) || AgentFormText.IsZeroFormValue(text))
                continue;
            // A table's text starts with a line break (its rows are a nested list): keep it.
            answers.Add(new AgentFormAnswer(LabelOf(control), AgentFormText.IsTable(control.Type) ? text! : text!.Trim()));
        }

        return answers;
    }

    /// <summary>
    /// A table's rows as lines <c>- Row n: Column: value; Column: value</c>, the columns in form order. A cell is found by the column's
    /// jsonId, name, stored column name or label (rows are saved with any of them). Empty, default-zero, file and calculated cells are
    /// left out, and a row with nothing filled is left out. Null when no row has a value or the value is not a list of rows.
    /// </summary>
    private static string? TableText(IReadOnlyList<AgentFormControl> columns, string? raw)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed[0] != '[')
            return null;
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(trimmed);
        }
        catch (JsonException)
        {
            return null; // not a list of rows: nothing a person could read as a table
        }

        using (doc)
        {
            var answerColumns = columns.Where(c => !AgentFormText.IsCalculated(c.Type) && !NonAnswerTypes.Contains(c.Type)).ToList();
            var lines = new List<string>();
            var rowNumber = 0;
            foreach (var row in doc.RootElement.EnumerateArray())
            {
                rowNumber++;
                if (row.ValueKind != JsonValueKind.Object)
                    continue;
                var cells = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
                foreach (var prop in row.EnumerateObject())
                    cells.TryAdd(prop.Name.Trim(), prop.Value);

                var parts = new List<string>();
                foreach (var column in answerColumns)
                {
                    if (CellOf(cells, column) is not { } cell)
                        continue;
                    var text = AgentFormText.ToText(cell);
                    if (AgentFormText.IsEmptyFormValue(text) || AgentFormText.IsZeroFormValue(text))
                        continue;
                    parts.Add($"{LabelOf(column)}: {text!.Trim().Replace('\n', ' ')}");
                }

                if (parts.Count > 0)
                    lines.Add($"- Row {rowNumber}: {string.Join("; ", parts)}");
            }

            return lines.Count == 0 ? null : "\n" + string.Join("\n", lines);
        }
    }

    private static JsonElement? CellOf(Dictionary<string, JsonElement> cells, AgentFormControl column)
    {
        foreach (var key in new[] { column.JsonId, column.Name, column.ColumnName, column.Label })
        {
            if (!string.IsNullOrWhiteSpace(key) && cells.TryGetValue(key.Trim(), out var value))
                return value;
        }

        return null;
    }

    private static string LabelOf(AgentFormControl control) =>
        string.IsNullOrWhiteSpace(control.Label) ? control.JsonId : control.Label.Trim();

    /// <summary>The note as Markdown: a short heading and one line per answer.</summary>
    public static string Build(IReadOnlyList<AgentFormAnswer> answers)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Form answers");
        sb.AppendLine();
        sb.AppendLine("This request was submitted through a form, not by email. Each line is a form field and the answer typed into it.");
        sb.AppendLine();
        foreach (var answer in answers)
        {
            // A multi-line answer stays inside its list item; a table's rows (value starting with a line break) become a nested list.
            var value = answer.Value.Replace("\r\n", "\n").Replace('\r', '\n');
            var nested = value.StartsWith('\n');
            value = value.Replace("\n", "\n  ");
            sb.Append("- **").Append(answer.Label.Replace("\n", " ")).Append("**:").Append(nested ? string.Empty : " ").AppendLine(value);
        }

        return sb.ToString();
    }

    /// <summary>A stored value as text: a JSON list (multi-select) becomes "a, b"; anything else is kept as written.</summary>
    private static string? ValueText(string? raw)
    {
        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed[0] != '[')
            return trimmed;
        try
        {
            using var doc = JsonDocument.Parse(trimmed);
            return AgentFormText.ToText(doc.RootElement);
        }
        catch (JsonException)
        {
            return trimmed; // not JSON after all: the typed text itself
        }
    }

    private static void Add(HashSet<string> ids, string? id)
    {
        if (!string.IsNullOrWhiteSpace(id))
            ids.Add(id.Trim());
    }
}
