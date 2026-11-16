using System.Text;
using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Turns the stored steps of a RUNNING agent run (<c>trace.steps</c> of <c>GET agent-runs/{id}?detail=summary</c>) into the short progress list
/// the ticket shows. Only an allow-list of tool arguments is ever shown (a document name, a search query, a rule id), clipped, with control
/// characters removed; nothing else of a step's request or response leaves this class. The agents service has already redacted secrets.
/// A step is stored AFTER it finished, so the list is the finished steps plus one synthesized "current" line.
/// </summary>
public static class AgentLiveSteps
{
    public const int MaxArgChars = 80;
    public const int MaxSteps = 40;

    /// <summary>The list for one run record: the finished steps and the current line.</summary>
    public static IReadOnlyList<AgentLiveStep> FromTrace(JsonElement trace)
    {
        var steps = new List<AgentLiveStep>();
        string? lastKind = null;
        if (trace.ValueKind == JsonValueKind.Object && trace.TryGetProperty("steps", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var s in arr.EnumerateArray())
            {
                var kind = Str(s, "kind");
                var label = LabelFor(kind, s);
                if (label == null)
                    continue;
                lastKind = kind == "model_call" && Str(s, "status") == "failed" ? "model_call_failed" : kind;
                // The same label twice in a row is one line (several model calls in a row read as one "Thinking").
                if (steps.Count > 0 && steps[^1].Label == label)
                {
                    var prev = steps[^1];
                    steps[^1] = prev with { Ms = (prev.Ms ?? 0) + (Int(s, "ms") ?? 0) };
                    continue;
                }
                steps.Add(new AgentLiveStep(kind!, label, Int(s, "ms"), Time(s, "at")));
            }
        }

        if (steps.Count > MaxSteps)
            steps = steps.Skip(steps.Count - MaxSteps).ToList();
        // What is happening now: before any step the run is starting; after a model call its tools run; after anything else the model is thinking.
        var current = lastKind switch
        {
            null => "Starting",
            "model_call" => "Running the tools the model asked for",
            _ => "Thinking",
        };
        steps.Add(new AgentLiveStep("current", current, null, null));
        return steps;
    }

    private static string? LabelFor(string? kind, JsonElement s)
    {
        switch (kind)
        {
            case "model_call":
                return Str(s, "status") == "failed" ? "The model call failed, trying again" : "Thinking";
            case "validator":
                return "Checking the answer against the rules";
            case "repair":
                return "Correcting the answer";
            case "tool_call":
                return ToolLabel(Str(s, "name"), s.TryGetProperty("arguments", out var a) ? a : default);
            default:
                return null;
        }
    }

    private static string? ToolLabel(string? name, JsonElement args)
    {
        if (string.IsNullOrWhiteSpace(name))
            return null; // the engine's own bookkeeping rows (e.g. input_notes) have no tool name
        string? Arg(string key) => Clip(Str(args, key));
        switch (name)
        {
            case "read_document":
            case "read_attachment":
            {
                var doc = Arg("doc_id") ?? Arg("name");
                var page = args.ValueKind == JsonValueKind.Object && args.TryGetProperty("page", out var p) && p.ValueKind == JsonValueKind.Number ? $" (page {p.GetRawText()})" : string.Empty;
                return doc == null ? "Reading a document" : $"Reading {doc}{page}";
            }
            case "read_email":
                return "Reading the email";
            case "list_attachments":
                return "Listing the attachments";
            case "detect_headings":
                return "Finding the sections of the specification";
            case "read_form_fields":
                return "Reading the form fields";
            case "search_memory":
            {
                var q = Arg("query");
                var c = Arg("collection");
                var where = c == null ? "the catalog" : c;
                return q == null ? $"Searching {where}" : $"Searching {where} for '{q}'";
            }
            case "search_rules":
            {
                var q = Arg("query");
                return q == null ? "Searching the rules" : $"Searching the rules for '{q}'";
            }
            case "get_rule":
            case "load_rule":
            {
                var rule = Arg("rule_key") ?? Arg("name");
                return rule == null ? "Reading a rule" : $"Reading rule {rule}";
            }
            case "load_skill":
            {
                var skill = Arg("name");
                return skill == null ? "Reading guidance" : $"Reading the guidance '{skill}'";
            }
            case "lookup":
            {
                var table = Arg("table");
                return table == null ? "Looking up a value" : $"Looking up {table}";
            }
            case "calculate":
                return "Calculating";
            case "submit_output":
                return "Submitting the answer";
            default:
                // An unknown or custom tool shows only its name (a short identifier), never its arguments.
                return $"Using {Clip(name.Replace('_', ' '))}";
        }
    }

    private static string? Str(JsonElement e, string key) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int? Int(JsonElement e, string key) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) ? n : null;

    private static DateTimeOffset? Time(JsonElement e, string key) =>
        Str(e, key) is { } t && DateTimeOffset.TryParse(t, out var d) ? d : null;

    /// <summary>One line, no control characters, at most <see cref="MaxArgChars"/> characters (an ellipsis marks a cut). Null when nothing is left.</summary>
    public static string? Clip(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        var sb = new StringBuilder(Math.Min(value.Length, MaxArgChars + 1));
        foreach (var ch in value)
        {
            if (sb.Length >= MaxArgChars)
            {
                sb.Append('…');
                break;
            }
            sb.Append(char.IsControl(ch) ? ' ' : ch);
        }
        var text = sb.ToString().Trim();
        return text.Length == 0 ? null : text;
    }
}
