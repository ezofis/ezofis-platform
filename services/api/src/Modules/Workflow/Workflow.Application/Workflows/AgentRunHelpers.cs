using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>Dotted-path reads on a run output (<c>a.b</c>, <c>items[0].name</c>); a leading <c>output.</c> is accepted.</summary>
public static class AgentOutputPath
{
    public static bool TryGet(JsonElement root, string? path, out JsonElement value)
    {
        value = default;
        if (string.IsNullOrWhiteSpace(path))
            return false;
        var p = path.Trim();
        if (p.StartsWith("output.", StringComparison.OrdinalIgnoreCase))
            p = p["output.".Length..];

        var current = root;
        foreach (var segment in p.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = segment;
            int? index = null;
            var bracket = segment.IndexOf('[');
            if (bracket >= 0 && segment.EndsWith(']') && int.TryParse(segment[(bracket + 1)..^1], NumberStyles.None, CultureInfo.InvariantCulture, out var i))
            {
                name = segment[..bracket];
                index = i;
            }

            if (name.Length > 0)
            {
                if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty(name, out current))
                    return false;
            }

            if (index is { } idx)
            {
                if (current.ValueKind != JsonValueKind.Array || idx >= current.GetArrayLength())
                    return false;
                current = current[idx];
            }
        }

        value = current;
        return true;
    }

    /// <summary>The value as display text: strings as is, numbers/booleans as written, objects/arrays as JSON, null as empty.</summary>
    public static string? GetText(JsonElement root, string? path)
    {
        if (!TryGet(root, path, out var v))
            return null;
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Null or JsonValueKind.Undefined => null,
            _ => v.GetRawText(),
        };
    }

    public static bool TryGetDouble(JsonElement root, string? path, out double value)
    {
        value = 0;
        if (!TryGet(root, path, out var v))
            return false;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out value))
            return true;
        return v.ValueKind == JsonValueKind.String && double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out value);
    }

    public static bool TryGetDecimal(JsonElement root, string? path, out decimal value)
    {
        value = 0;
        if (!TryGet(root, path, out var v))
            return false;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDecimal(out value))
            return true;
        return v.ValueKind == JsonValueKind.String && decimal.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out value);
    }
}

/// <summary>Failure kinds of a failed run (<c>error</c> is "&lt;kind&gt;: &lt;message&gt;") and the retry rules.</summary>
public static class AgentFailure
{
    private static readonly HashSet<string> TransientKinds = new(StringComparer.OrdinalIgnoreCase)
    {
        "abandoned", "interrupted", "model_timeout", "model_error", "service_unavailable",
    };

    public const int DefaultMaxAttempts = 2;
    public const int AbsoluteMaxAttempts = 5;

    public static string? Kind(string? error)
    {
        if (string.IsNullOrWhiteSpace(error))
            return null;
        var colon = error.IndexOf(':');
        return (colon > 0 ? error[..colon] : error).Trim();
    }

    public static bool IsTransient(string? error) => Kind(error) is { } k && TransientKinds.Contains(k);

    /// <summary>
    /// Whether to start another attempt after a failed run. A transient failure (abandoned, interrupted, model timeout/error) gets exactly one
    /// extra attempt whatever the policy; policy <c>retry</c> allows up to <c>maxAttempts</c> attempts in total for any failure kind.
    /// </summary>
    public static bool ShouldRetry(AgentNodeSettings settings, int attempt, int firstAttempt, string? error)
    {
        // A client-side timeout leaves the first run in flight on the agents (their reaper ends it); a second run beside it would double the cost.
        if (string.Equals(Kind(error), "timeout", StringComparison.OrdinalIgnoreCase))
            return false;

        var policy = settings.OnFailed?.Policy;
        if (string.Equals(policy, AgentFailurePolicies.Retry, StringComparison.OrdinalIgnoreCase))
        {
            var max = Math.Clamp(settings.OnFailed?.MaxAttempts ?? DefaultMaxAttempts, 1, AbsoluteMaxAttempts);
            if (attempt - firstAttempt + 1 < max)
                return true;
        }

        return IsTransient(error) && attempt == firstAttempt;
    }
}

/// <summary>Ticket comment from the node's <c>display.commentTemplate</c> (plain text, <c>{{placeholder}}</c>, unknown ones render empty).</summary>
public static partial class AgentCommentTemplate
{
    public const string Default = "{{agent}}: {{outcome}}. {{summary}}";

    [GeneratedRegex(@"\{\{\s*([A-Za-z0-9_.\[\]]+)\s*\}\}")]
    private static partial Regex Placeholder();

    public static string Render(AgentNodeSettings settings, AgentRunEnvelope run)
    {
        var template = string.IsNullOrWhiteSpace(settings.Display?.CommentTemplate) ? Default : settings.Display!.CommentTemplate!;
        var text = Placeholder().Replace(template, m => Resolve(m.Groups[1].Value, settings, run) ?? string.Empty).Trim();
        return text;
    }

    /// <summary>Review runs: the validator errors that sent the run to review are listed under the comment.</summary>
    public static string WithReviewErrors(string comment, AgentRunEnvelope run)
    {
        if (run.Review == null || run.Review.Errors.Count == 0)
            return comment;
        var sb = new StringBuilder(comment);
        sb.Append("\nNeeds review:");
        foreach (var e in run.Review.Errors.Take(10))
            sb.Append("\n- ").Append(e.Id is { Length: > 0 } ? e.Id + ": " : string.Empty).Append(e.Message);
        return sb.ToString();
    }

    private static string? Resolve(string name, AgentNodeSettings settings, AgentRunEnvelope run)
    {
        switch (name.ToLowerInvariant())
        {
            case "summary": return run.Display.Summary ?? run.Summary ?? FromPath(settings.Display?.SummaryPath, run);
            case "insight": return run.Display.Insight ?? run.Insight ?? FromPath(settings.Display?.InsightPath, run);
            case "outcome": return run.Outcome;
            case "status": return run.Status;
            case "agent": return run.Agent;
            case "version": return run.AgentVersion.ToString(CultureInfo.InvariantCulture);
            case "confidence":
                if (settings.Scoring?.ConfidencePath != null && run.Output is { } o && AgentOutputPath.TryGetDouble(o, settings.Scoring.ConfidencePath, out var c))
                    return c.ToString("0.##", CultureInfo.InvariantCulture);
                return run.Display.Score?.ToString("0.##", CultureInfo.InvariantCulture);
        }

        if (name.StartsWith("output.", StringComparison.OrdinalIgnoreCase) && run.Output is { } output)
            return AgentOutputPath.GetText(output, name);
        return null;
    }

    private static string? FromPath(string? path, AgentRunEnvelope run) =>
        run.Output is { } o ? AgentOutputPath.GetText(o, path) : null;
}

/// <summary>Builds the one-row-per-node projection (contract 4.5) from a finished run. Node display paths win over the envelope's display.</summary>
public static class AgentSummaryRowBuilder
{
    public static AgentTicketSummaryRow Build(
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? nodeName,
        AgentNodeSettings settings,
        AgentRunEnvelope run,
        DateTimeOffset now)
    {
        var d = settings.Display;
        var output = run.Output;

        string? Text(string? path, string? fallback) =>
            (output is { } o ? AgentOutputPath.GetText(o, path) : null) is { Length: > 0 } t ? t : fallback;

        decimal? headline = run.Display.HeadlineAmount;
        if (output is { } ho && AgentOutputPath.TryGetDecimal(ho, d?.HeadlineAmountPath, out var h))
            headline = h;

        decimal? score = run.Display.Score is { } s ? (decimal)s : null;
        if (output is { } so && AgentOutputPath.TryGetDouble(so, d?.ScorePath ?? settings.Scoring?.ConfidencePath, out var sv))
            score = (decimal)sv;

        _ = Guid.TryParse(run.RunId, out var runId);
        return new AgentTicketSummaryRow(
            instanceId,
            activityId,
            workflowId,
            nodeName,
            run.Agent,
            run.AgentVersion,
            runId,
            run.Status,
            run.Outcome,
            Text(d?.InsightPath, run.Display.Insight ?? run.Insight),
            headline,
            Text(d?.CurrencyPath, run.Display.Currency),
            Text(d?.ReferencePath, run.Display.ReferenceNo),
            Text(d?.ProjectPath, run.Display.Project),
            Text(d?.PartyPath, run.Display.Party),
            score,
            now,
            now);
    }
}

/// <summary>
/// Ids the agents service accepts on a run request (<c>idempotency_key</c>, <c>activity_id</c>, <c>correlation_id</c>...): letters, digits and
/// <c>. _ : -</c>, 1 to 80 characters (agents <c>_ID_RE</c>). Longer or odd values get a 422 and the run never starts, so every such value
/// the API sends goes through here.
/// </summary>
public static class AgentRunKeys
{
    public const int MaxLength = 80;

    public static bool IsValid(string? value) =>
        !string.IsNullOrEmpty(value) && value.Length <= MaxLength && value.All(c => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or (>= '0' and <= '9') or '.' or '_' or ':' or '-');

    /// <summary>The value itself when the agents accept it; otherwise a stable short stand-in (<c>h-</c> + 20 hex of its SHA-256), never a lossy "sanitised" copy that two different ids could share.</summary>
    public static string Safe(string? value)
    {
        if (IsValid(value))
            return value!;
        return HashedId(value);
    }

    /// <summary>
    /// The idempotency key of a run. Readable <c>instance:activity:attempt</c> while that is valid (the same key as before for every id that already worked, so
    /// a retried job still finds its run), plus <c>:r-{unique}</c> for a re-run. When the readable form is too long or has other characters
    /// (a long activity id, a re-run marker) the activity part is hashed and the marker shortened: always valid, always at most 80 characters.
    /// <paramref name="unique"/> must differ per re-run and stay the same for the retries of one re-run.
    /// </summary>
    public static string IdempotencyKey(Guid? instanceId, string? activityId, int attempt, string? unique = null)
    {
        var marker = string.IsNullOrEmpty(unique) ? string.Empty : ":r-" + new string(unique.Where(char.IsLetterOrDigit).Take(16).ToArray());
        var readable = $"{instanceId?.ToString("D") ?? "-"}:{activityId ?? "-"}:{attempt}{marker}";
        if (IsValid(readable))
            return readable;
        // Compact form: 32 (instance, N) + 1 + 22 (hashed activity) + 1 + up to 4 (attempt <= 1000) + 19 (marker) = 79 at most.
        return $"{instanceId?.ToString("N") ?? "-"}:{HashedId(activityId)}:{attempt}{marker}";
    }

    private static string HashedId(string? value) =>
        "h-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(value ?? string.Empty)))[..20].ToLowerInvariant();
}
