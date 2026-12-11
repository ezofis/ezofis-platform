using System.Text.Json;
using System.Text.Json.Serialization;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Application.Contracts;

// Contract 4.2 (contracts/agent-builder/run-envelope.schema.json): the agents service's run result, snake_case as it comes over the wire.

public static class AgentRunStatuses
{
    public const string Queued = "queued";
    public const string Running = "running";
    public const string Succeeded = "succeeded";
    public const string Review = "review";
    public const string Failed = "failed";

    public static bool IsFinished(string? status) => status is Succeeded or Review or Failed;
}

public sealed record AgentRunEnvelope
{
    [JsonPropertyName("run_id")] public string RunId { get; init; } = string.Empty;
    [JsonPropertyName("agent")] public string Agent { get; init; } = string.Empty;
    [JsonPropertyName("agent_version")] public int AgentVersion { get; init; }
    /// <summary>See <see cref="AgentRunStatuses"/>.</summary>
    [JsonPropertyName("status")] public string Status { get; init; } = AgentRunStatuses.Running;
    /// <summary>The routing outcome (QUALIFY...), the definition's review outcome for status review, null for failed/running.</summary>
    [JsonPropertyName("outcome")] public string? Outcome { get; init; }
    /// <summary>Null unless status is succeeded. A review/failed run never has an accepted output.</summary>
    [JsonPropertyName("output")] public JsonElement? Output { get; init; }
    [JsonPropertyName("summary")] public string? Summary { get; init; }
    [JsonPropertyName("insight")] public string? Insight { get; init; }
    [JsonPropertyName("warnings")] public List<AgentRunWarning> Warnings { get; init; } = new();
    [JsonPropertyName("usage")] public AgentRunUsage Usage { get; init; } = new();
    [JsonPropertyName("correlation_id")] public string? CorrelationId { get; init; }
    [JsonPropertyName("model_ref")] public string? ModelRef { get; init; }
    [JsonPropertyName("model_params")] public JsonElement? ModelParams { get; init; }
    /// <summary>Failed runs only: "&lt;kind&gt;: &lt;message&gt;" (kinds in the contract, e.g. abandoned, model_timeout).</summary>
    [JsonPropertyName("error")] public string? Error { get; init; }
    [JsonPropertyName("review")] public AgentRunReview? Review { get; init; }
    [JsonPropertyName("display")] public AgentRunDisplay Display { get; init; } = new();
    /// <summary>Rows of shared tables a succeeded run asked to add or update; nothing is saved until the platform applies them.</summary>
    [JsonPropertyName("table_changes")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<DataTableAgentChange>? TableChanges { get; init; }
}

public sealed record AgentRunWarning
{
    [JsonPropertyName("rule")] public string? Rule { get; init; }
    /// <summary><c>warn</c> or <c>block</c>.</summary>
    [JsonPropertyName("level")] public string Level { get; init; } = "warn";
    [JsonPropertyName("msg")] public string? Msg { get; init; }
    [JsonPropertyName("path")] public string Path { get; init; } = string.Empty;
}

public sealed record AgentRunUsage
{
    [JsonPropertyName("tokens_in")] public int TokensIn { get; init; }
    [JsonPropertyName("tokens_out")] public int TokensOut { get; init; }
    [JsonPropertyName("latency_ms")] public int LatencyMs { get; init; }
    [JsonPropertyName("tool_calls")] public int ToolCalls { get; init; }
    /// <summary>Part of <c>tokens_in</c> the provider served from its prompt cache (0 when not reported).</summary>
    [JsonPropertyName("cached_tokens_in")] public int CachedTokensIn { get; init; }
    /// <summary><c>tokens_in</c> + <c>tokens_out</c>, cached input counted in full.</summary>
    [JsonPropertyName("tokens_raw")] public int TokensRaw { get; init; }
    /// <summary>Tokens as counted against the token budget (cached input at the definition's cached_token_weight).</summary>
    [JsonPropertyName("tokens_weighted")] public int TokensWeighted { get; init; }
    /// <summary>Identical pure tool calls answered from memory within the run.</summary>
    [JsonPropertyName("duplicate_tool_calls")] public int DuplicateToolCalls { get; init; }
}

public sealed record AgentRunReview
{
    [JsonPropertyName("reason")] public string? Reason { get; init; }
    [JsonPropertyName("repairs")] public int? Repairs { get; init; }
    [JsonPropertyName("errors")] public List<AgentRunReviewError> Errors { get; init; } = new();
    /// <summary>FAILED validation: for the reviewer only, never an accepted result.</summary>
    [JsonPropertyName("rejected_output")] public JsonElement? RejectedOutput { get; init; }
    [JsonPropertyName("note")] public string? Note { get; init; }
}

public sealed record AgentRunReviewError
{
    [JsonPropertyName("id")] public string? Id { get; init; }
    [JsonPropertyName("message")] public string? Message { get; init; }
    [JsonPropertyName("path")] public string? Path { get; init; }
}

/// <summary>Values resolved by the agents service from the definition's display block (node display paths are applied by the engine).</summary>
public sealed record AgentRunDisplay
{
    [JsonPropertyName("tab_title")] public string? TabTitle { get; init; }
    [JsonPropertyName("insight")] public string? Insight { get; init; }
    [JsonPropertyName("summary")] public string? Summary { get; init; }
    [JsonPropertyName("headline_amount")] public decimal? HeadlineAmount { get; init; }
    [JsonPropertyName("currency")] public string? Currency { get; init; }
    [JsonPropertyName("score")] public double? Score { get; init; }
    [JsonPropertyName("reference_no")] public string? ReferenceNo { get; init; }
    [JsonPropertyName("project")] public string? Project { get; init; }
    [JsonPropertyName("party")] public string? Party { get; init; }
    [JsonPropertyName("chip")] public AgentRunChip? Chip { get; init; }
}

public sealed record AgentRunChip
{
    [JsonPropertyName("label")] public string Label { get; init; } = string.Empty;
    /// <summary>neutral | info | success | warning | danger.</summary>
    [JsonPropertyName("tone")] public string Tone { get; init; } = "neutral";
}
