using System.Text.Json;
using System.Text.Json.Serialization;

namespace SaaSApp.Workflow.Application.Contracts;

// Contract 4.1 (contracts/agent-builder/node-settings.schema.json). Workflow JSON: Blocks[].Settings.agentNode, camelCase.
// Records only: no behaviour. P2-B owns the reader that produces them from the stored workflow JSON.

/// <summary>Settings of one Agent node. Rule ids are <c>ActionsJson[].Id</c> values of the node's outgoing rules, never labels.</summary>
public sealed record AgentNodeSettings
{
    [JsonPropertyName("schemaVersion")] public int? SchemaVersion { get; init; }
    [JsonPropertyName("agentSlug")] public string AgentSlug { get; init; } = string.Empty;
    /// <summary><c>latest</c> or <c>pinned</c> (see <see cref="AgentVersionPolicies"/>).</summary>
    [JsonPropertyName("versionPolicy")] public string VersionPolicy { get; init; } = AgentVersionPolicies.Latest;
    [JsonPropertyName("pinnedVersion")] public int? PinnedVersion { get; init; }
    [JsonPropertyName("timeoutSec")] public int? TimeoutSec { get; init; }
    /// <summary><c>auto</c> (default) or <c>on_request</c>.</summary>
    [JsonPropertyName("runMode")] public string? RunMode { get; init; }
    [JsonPropertyName("inputs")] public AgentNodeInputs? Inputs { get; init; }
    [JsonPropertyName("form")] public AgentNodeForm? Form { get; init; }
    /// <summary>Run outcome (e.g. QUALIFY) -> outgoing rule id.</summary>
    [JsonPropertyName("outcomes")] public Dictionary<string, string> Outcomes { get; init; } = new();
    [JsonPropertyName("onFailed")] public AgentNodeFailurePolicy OnFailed { get; init; } = new();
    [JsonPropertyName("scoring")] public AgentNodeScoring? Scoring { get; init; }
    /// <summary>Validator id -> <c>error</c> | <c>warn</c>.</summary>
    [JsonPropertyName("validatorOverrides")] public Dictionary<string, string>? ValidatorOverrides { get; init; }
    /// <summary>Optional: the agent's master name (its <c>records</c> entry, e.g. <c>po_master</c>) -> the form id this node uses instead,
    /// or <c>table:{id}</c> for a table of Settings > Tables. Lets each workflow use its own master with the same agent version. Absent or
    /// empty = the agent's own forms.</summary>
    [JsonPropertyName("recordSources")] public Dictionary<string, string>? RecordSources { get; init; }
    [JsonPropertyName("display")] public AgentNodeDisplay? Display { get; init; }
    /// <summary>Optional: also save the run's answer as the ticket's AP result row (see <see cref="AgentNodeApResult"/>). Absent = off.</summary>
    [JsonPropertyName("apResult")] public AgentNodeApResult? ApResult { get; init; }
}

/// <summary>
/// Makes a generic agent node feed the screens built for the AP agent (Decision Details, AP Dashboard, request list columns, Agent
/// Activity): after a succeeded run, the object at <see cref="Path"/> of the run output (the whole output when empty) is stored as the
/// ticket's <c>workflow.agent_data_validation_&lt;wf&gt;</c> row, the same row the AP agent writes. The object is expected to have the
/// shape of the AP agent's response (AIAGENTResponse). Off unless <see cref="Enabled"/> is true; it never changes the route or the form.
/// </summary>
public sealed record AgentNodeApResult
{
    [JsonPropertyName("enabled")] public bool Enabled { get; init; }
    /// <summary>Dotted path in the run output, e.g. <c>ap_result</c>. Empty or absent = the whole output.</summary>
    [JsonPropertyName("path")] public string? Path { get; init; }
    /// <summary>
    /// Also file the ticket's document as the AP agent does: the answer's fields go into the document's repository metadata (fill-only)
    /// and the document moves into its folder structure. The document is the ticket's first attachment archived in a repository.
    /// Only with <see cref="Enabled"/>; off by default.
    /// </summary>
    [JsonPropertyName("fileDocument")] public bool FileDocument { get; init; }
}

public static class AgentVersionPolicies
{
    public const string Latest = "latest";
    public const string Pinned = "pinned";
}

public static class AgentFailurePolicies
{
    public const string RouteToReview = "route_to_review";
    public const string Retry = "retry";
    public const string Stop = "stop";
}

public sealed record AgentNodeInputs
{
    /// <summary>The string <c>"all"</c> or an array of attachment ids.</summary>
    [JsonPropertyName("attachments")] public JsonElement? Attachments { get; init; }
    /// <summary>inputs.&lt;key&gt; -> <c>ticket.*</c> or <c>form.&lt;controlJsonId&gt;</c>.</summary>
    [JsonPropertyName("fields")] public Dictionary<string, string>? Fields { get; init; }
    /// <summary>inputs.steps.&lt;key&gt; -> activity id of an earlier agent node.</summary>
    [JsonPropertyName("steps")] public Dictionary<string, string>? Steps { get; init; }
    [JsonPropertyName("nodeNote")] public string? NodeNote { get; init; }
    /// <summary><c>auto</c> (default, also when absent) reads images and scanned PDF pages with OCR; <c>off</c> reads the text layer only.</summary>
    [JsonPropertyName("ocr")] public string? Ocr { get; init; }
    /// <summary>
    /// <c>on</c>: a ticket with no email (.eml) gets its filled form answers as one extra input file, <c>Form.md</c>, built for the run
    /// only (never saved on the ticket). Fields an agent step writes are left out. <c>off</c> (default, also when absent): never, so
    /// existing agent steps keep exactly the inputs they had.
    /// </summary>
    [JsonPropertyName("formNote")] public string? FormNote { get; init; }
}

public static class AgentFormNoteModes
{
    public const string On = "on";
    public const string Off = "off";

    /// <summary>True only when the node explicitly turned the form note on; anything else (absent, empty, unknown) keeps the default, off.</summary>
    public static bool IsOn(string? mode) => string.Equals(mode?.Trim(), On, StringComparison.OrdinalIgnoreCase);
}

public static class AgentOcrModes
{
    public const string Auto = "auto";
    public const string Off = "off";

    /// <summary>True only when the node explicitly turned OCR off; anything else (absent, empty, unknown) keeps the default, auto.</summary>
    public static bool IsOff(string? mode) => string.Equals(mode?.Trim(), Off, StringComparison.OrdinalIgnoreCase);
}

public sealed record AgentNodeForm
{
    [JsonPropertyName("formId")] public string FormId { get; init; } = string.Empty;
    [JsonPropertyName("mapping")] public List<AgentMappingEntry> Mapping { get; init; } = new();
    [JsonPropertyName("protectedFields")] public List<string>? ProtectedFields { get; init; }
    [JsonPropertyName("skipCalculated")] public bool? SkipCalculated { get; init; }
    [JsonPropertyName("numberSeries")] public AgentNumberSeriesRef? NumberSeries { get; init; }
}

/// <summary>One output path -> form control. <c>Kind</c> is <c>field</c> or <c>table</c> (table needs <c>Columns</c>).</summary>
public sealed record AgentMappingEntry
{
    [JsonPropertyName("path")] public string Path { get; init; } = string.Empty;
    [JsonPropertyName("kind")] public string Kind { get; init; } = "field";
    [JsonPropertyName("controlJsonId")] public string ControlJsonId { get; init; } = string.Empty;
    [JsonPropertyName("columns")] public List<AgentMappingColumn>? Columns { get; init; }
}

public sealed record AgentMappingColumn
{
    [JsonPropertyName("path")] public string Path { get; init; } = string.Empty;
    [JsonPropertyName("columnJsonId")] public string ColumnJsonId { get; init; } = string.Empty;
}

public sealed record AgentNumberSeriesRef
{
    [JsonPropertyName("name")] public string Name { get; init; } = string.Empty;
    [JsonPropertyName("controlJsonId")] public string ControlJsonId { get; init; } = string.Empty;
    /// <summary>Numbers derived from the series number (e.g. <c>EST-0007</c> -> <c>EST-0007-Q2</c> on another control).</summary>
    [JsonPropertyName("derived")] public List<AgentDerivedNumber>? Derived { get; init; }
}

/// <summary>
/// A control that gets <c>&lt;series number&gt;-&lt;Suffix&gt;</c> when the output says so: <see cref="WhenPath"/> must resolve to a value equal to
/// <see cref="WhenEquals"/> (case-insensitive), or to any non-empty value when <see cref="WhenEquals"/> is null. Otherwise the control is left alone.
/// </summary>
public sealed record AgentDerivedNumber
{
    [JsonPropertyName("controlJsonId")] public string ControlJsonId { get; init; } = string.Empty;
    [JsonPropertyName("suffix")] public string Suffix { get; init; } = string.Empty;
    [JsonPropertyName("whenPath")] public string WhenPath { get; init; } = string.Empty;
    [JsonPropertyName("whenEquals")] public string? WhenEquals { get; init; }
}

public sealed record AgentNodeFailurePolicy
{
    /// <summary>See <see cref="AgentFailurePolicies"/>.</summary>
    [JsonPropertyName("policy")] public string Policy { get; init; } = AgentFailurePolicies.RouteToReview;
    [JsonPropertyName("ruleId")] public string? RuleId { get; init; }
    [JsonPropertyName("maxAttempts")] public int? MaxAttempts { get; init; }
}

public sealed record AgentNodeScoring
{
    [JsonPropertyName("confidencePath")] public string? ConfidencePath { get; init; }
    [JsonPropertyName("autoProceedAt")] public double? AutoProceedAt { get; init; }
    [JsonPropertyName("reviewBelow")] public double? ReviewBelow { get; init; }
}

public sealed record AgentNodeDisplay
{
    [JsonPropertyName("tabTitle")] public string? TabTitle { get; init; }
    /// <summary>Ticket view only: show this node's result inside the tab of the next Agent step instead of its own tab (null/false = own tab).</summary>
    [JsonPropertyName("showWithNext")] public bool? ShowWithNext { get; init; }
    /// <summary>Ticket view only: how the result is drawn. Null or "default" = the schema-driven result view; "quote-form" = the quote screen (quotes, line items, totals) over the form the mapper wrote.</summary>
    [JsonPropertyName("renderer")] public string? Renderer { get; init; }
    [JsonPropertyName("commentTemplate")] public string? CommentTemplate { get; init; }
    [JsonPropertyName("insightPath")] public string? InsightPath { get; init; }
    [JsonPropertyName("summaryPath")] public string? SummaryPath { get; init; }
    [JsonPropertyName("headlineAmountPath")] public string? HeadlineAmountPath { get; init; }
    [JsonPropertyName("currencyPath")] public string? CurrencyPath { get; init; }
    [JsonPropertyName("scorePath")] public string? ScorePath { get; init; }
    [JsonPropertyName("referencePath")] public string? ReferencePath { get; init; }
    [JsonPropertyName("projectPath")] public string? ProjectPath { get; init; }
    [JsonPropertyName("partyPath")] public string? PartyPath { get; init; }
}
