using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// Who sees a run's technical side (Phase 4, P4-7 e; decision D11). A Tenant Admin and EZOFIS staff get every field. Everyone else gets the
/// plain-language record only: the model name and reference, token counts, cost, the run id, the correlation id and the raw trace are REMOVED
/// from the response here (allow-lists, so a field added later stays hidden until someone adds it on purpose). The browser is never trusted
/// to hide anything. The step sentences (<c>trace.narrative</c>, <c>trace.steps[].sentence</c>) are written by the agents service.
/// </summary>
public static class AgentRunVisibility
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    // What a normal user's run envelope keeps.
    private static readonly HashSet<string> EnvelopeKeep = new(StringComparer.Ordinal)
    {
        "agent", "agent_version", "status", "outcome", "output", "summary", "insight", "warnings", "error", "review", "display",
    };

    // The run record's own fields (GET runs/{id}: record).
    private static readonly HashSet<string> RecordKeep = new(StringComparer.Ordinal) { "status", "outcome", "started_at", "finished_at", "attempt" };

    // One trace step: when and in which order, never what went to or came from the model.
    private static readonly HashSet<string> StepKeep = new(StringComparer.Ordinal) { "seq", "kind", "at", "ms", "sentence" };

    // Failure kinds whose message is safe to show as it is. Any other kind (model_*, no_tool_support, unsupported_tool, ...) can carry a model or
    // deployment name, so only a generic sentence is shown.
    private static readonly HashSet<string> SafeErrorKinds = new(StringComparer.Ordinal)
    {
        "bad_input", "output_schema", "resource_missing", "round_limit", "no_output", "validators_unavailable", "interrupted", "abandoned",
        "run_not_started", "run_record_unavailable",
    };

    public static bool CanSeeInternals(AgentBuilderCaller caller) => caller.IsStaff || caller.IsTenantAdmin;

    /// <summary>The run envelope without model, tokens, run id and cost.</summary>
    public static JsonObject EnvelopeForViewer(JsonObject envelope)
    {
        var o = Keep(envelope, EnvelopeKeep);
        if (o["error"] is JsonValue ev && ev.TryGetValue<string>(out var error))
            o["error"] = SafeError(error);
        return o;
    }

    /// <summary>The body of GET runs/{id}: <c>{run, record, trace}</c> reduced to what a normal user may see, plus <c>restricted: true</c>.</summary>
    public static JsonNode RunRecordForViewer(JsonNode? root)
    {
        if (root is not JsonObject src)
            throw new JsonException("The run record is not an object.");
        var result = new JsonObject();
        if (src["run"] is JsonObject run)
            result["run"] = EnvelopeForViewer(run);
        if (src["record"] is JsonObject record)
            result["record"] = Keep(record, RecordKeep);
        var trace = new JsonObject();
        if (src["trace"] is JsonObject t)
        {
            if (t["narrative"] is JsonArray narrative)
                trace["narrative"] = narrative.DeepClone();
            var steps = new JsonArray();
            if (t["steps"] is JsonArray arr)
                foreach (var step in arr)
                    if (step is JsonObject s)
                        steps.Add(Keep(s, StepKeep));
            trace["steps"] = steps;
        }
        result["trace"] = trace;
        result["restricted"] = true;
        return result;
    }

    /// <summary>The body of GET .../agent-runs: <c>{runs: [{..., run: envelope}]}</c>.</summary>
    public static JsonNode InstanceRunsForViewer(object value)
    {
        var node = JsonSerializer.SerializeToNode(value, Web) ?? new JsonObject();
        if (node["runs"] is JsonArray arr)
            foreach (var item in arr)
                if (item is JsonObject o && o["run"] is JsonObject run)
                    o["run"] = EnvelopeForViewer(run);
        return node;
    }

    /// <summary>The body of GET .../agent-runs/live: the run id is removed; the steps are short labels already.</summary>
    public static JsonNode LiveForViewer(object value)
    {
        var node = JsonSerializer.SerializeToNode(value, Web) ?? new JsonObject();
        if (node["live"] is JsonObject live)
            live.Remove("runId");
        return node;
    }

    /// <summary>The body of the re-run endpoint: <c>runId</c> removed, the new run's envelope reduced.</summary>
    public static JsonNode RerunForViewer(object value)
    {
        var node = JsonSerializer.SerializeToNode(value, Web) ?? new JsonObject();
        if (node is JsonObject o)
        {
            o.Remove("runId");
            if (o["run"] is JsonObject run)
                o["run"] = EnvelopeForViewer(run);
        }
        return node;
    }

    private static JsonObject Keep(JsonObject source, HashSet<string> keep)
    {
        var o = new JsonObject();
        foreach (var (key, value) in source)
            if (keep.Contains(key))
                o[key] = value?.DeepClone();
        return o;
    }

    private static string SafeError(string error)
    {
        var colon = error.IndexOf(':');
        var kind = colon > 0 ? error[..colon].Trim() : error.Trim();
        return SafeErrorKinds.Contains(kind) ? error : $"{(kind.Length is > 0 and <= 40 ? kind : "error")}: The agent could not finish this run.";
    }
}
