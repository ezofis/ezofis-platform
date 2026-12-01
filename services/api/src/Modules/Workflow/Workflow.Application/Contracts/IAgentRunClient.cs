using System.Text.Json;

namespace SaaSApp.Workflow.Application.Contracts;

// Contract 4.4. Engine (P2-B) -> agents service (contracts/agent-builder/agents-service-additions.md). Implemented by P2-B's AgentRunClient;
// every other package fakes it in tests. The tenant comes from the ambient tenant context, never from a caller-supplied value.

/// <summary>What the engine sends to start one run of one node.</summary>
public sealed record AgentRunRequest
{
    public string AgentSlug { get; init; } = string.Empty;
    /// <summary>Null = the published version; a number pins that version (the client resolves it to the version id).</summary>
    public int? Version { get; init; }
    /// <summary>The run's <c>inputs</c> object (files with blob_path, fields, steps). Built by the engine from the node settings.</summary>
    public JsonElement Inputs { get; init; }
    /// <summary><c>instance:activity:attempt</c> (the client defaults it from the three ids).</summary>
    public string? IdempotencyKey { get; init; }
    public string? CorrelationId { get; init; }
    public Guid? WorkflowId { get; init; }
    public Guid? InstanceId { get; init; }
    public string? ActivityId { get; init; }
    public int Attempt { get; init; } = 1;
    public string? NodeNote { get; init; }
    /// <summary>The node's OCR setting (<see cref="AgentOcrModes"/>). Only <c>off</c> is sent; the agents service defaults to auto.</summary>
    public string? Ocr { get; init; }
    /// <summary>Validator id -> error | warn.</summary>
    public IReadOnlyDictionary<string, string>? ValidatorSeverity { get; init; }
    /// <summary>Master name -> form id (sent as <c>overrides.record_sources</c>).</summary>
    public IReadOnlyDictionary<string, string>? RecordSources { get; init; }
    /// <summary><c>workflow</c>, <c>test</c> or <c>rerun</c> (audit only).</summary>
    public string SourceKind { get; init; } = "workflow";
}

/// <summary>The 202 answer of an async run (or the stored run when the idempotency key was seen before).</summary>
public sealed record AgentRunStartResult(string RunId, bool Created, string Status, string? CorrelationId);

/// <summary>A stored run: the envelope plus the bookkeeping fields of the run record that are not part of the envelope.</summary>
public sealed record AgentStoredRun(AgentRunEnvelope Envelope, string? AgentVersionId, int? Attempt, IReadOnlyList<AgentRunNarrativeLine>? Narrative = null);

/// <summary>
/// One step of a run as a short plain sentence (Phase 4, P4-7 d), written by the agents service from the stored step: "Looked up rule RT-014",
/// "Check failed: ... , fixed on repair 1". For every user; it holds no model name, token count or raw payload.
/// </summary>
public sealed record AgentRunNarrativeLine(
    [property: System.Text.Json.Serialization.JsonPropertyName("seq")] int? Seq,
    [property: System.Text.Json.Serialization.JsonPropertyName("kind")] string Kind,
    [property: System.Text.Json.Serialization.JsonPropertyName("text")] string Text,
    /// <summary><c>neutral</c> | <c>success</c> | <c>warning</c>.</summary>
    [property: System.Text.Json.Serialization.JsonPropertyName("tone")] string Tone);

public interface IAgentRunClient
{
    /// <summary>The run's envelope plus record fields (agent version id, attempt). The default reads the envelope only.</summary>
    async Task<AgentStoredRun?> GetStoredAsync(string runId, CancellationToken cancellationToken = default)
    {
        var env = await GetAsync(runId, cancellationToken);
        return env == null ? null : new AgentStoredRun(env, null, null);
    }

    /// <summary>The progress of the RUNNING run of one Agent node on one ticket (its finished steps as labels); null when no run of that node is running.</summary>
    Task<AgentLiveRun?> GetLiveAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default) =>
        Task.FromResult<AgentLiveRun?>(null);

    /// <summary>Starts an async run (mode async, role workflow_engine). Safe to call twice with the same idempotency key.</summary>
    Task<AgentRunStartResult> StartAsync(AgentRunRequest request, CancellationToken cancellationToken = default);

    /// <summary>The run's current envelope (running until finished). Null when the run does not exist.</summary>
    Task<AgentRunEnvelope?> GetAsync(string runId, CancellationToken cancellationToken = default);

    /// <summary>Waits (polling) until the run is finished or <paramref name="timeout"/> passes; returns the last envelope seen.</summary>
    Task<AgentRunEnvelope> WaitAsync(string runId, TimeSpan timeout, CancellationToken cancellationToken = default);
}
