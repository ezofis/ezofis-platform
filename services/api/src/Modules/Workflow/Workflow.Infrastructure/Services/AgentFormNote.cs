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
    /// The answers a person typed, in form order: top-level controls only (no table or table column), no calculated, file or layout
    /// control, no control an agent writes, and no empty or default-zero value.
    /// </summary>
    public static IReadOnlyList<AgentFormAnswer> Answers(
        IReadOnlyList<AgentFormControl> controls,
        IReadOnlyDictionary<string, string> values,
        IReadOnlySet<string> agentWritten)
    {
        var answers = new List<AgentFormAnswer>();
        foreach (var control in AgentFormText.TopLevel(controls).OrderBy(c => c.Id))
        {
            if (AgentFormText.IsTable(control.Type) || AgentFormText.IsCalculated(control.Type) || NonAnswerTypes.Contains(control.Type)
                || agentWritten.Contains(control.JsonId)
                || !values.TryGetValue(control.JsonId, out var raw))
                continue;
            var text = ValueText(raw);
            if (AgentFormText.IsEmptyFormValue(text) || AgentFormText.IsZeroFormValue(text))
                continue;
            var label = string.IsNullOrWhiteSpace(control.Label) ? control.JsonId : control.Label.Trim();
            answers.Add(new AgentFormAnswer(label, text!.Trim()));
        }

        return answers;
    }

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
            // A multi-line answer stays inside its list item.
            var value = answer.Value.Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\n  ");
            sb.Append("- **").Append(answer.Label.Replace("\n", " ")).Append("**: ").AppendLine(value);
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
