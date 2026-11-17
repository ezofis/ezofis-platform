using System.Text.Json;

namespace SaaSApp.Workflow.Application.Contracts;

// Contract 4.4. Run output + node settings -> ticket form (P2-C). Writes through the existing form paths
// (IWorkflowApAgentMoveNextService.ApplyFormDataToEzfbAsync / MoveToNextStepCommand.FormDataFields); never edits FtlAgentPipelineService.

public sealed record AgentMapRequest
{
    public Guid WorkflowId { get; init; }
    public Guid InstanceId { get; init; }
    public string ActivityId { get; init; } = string.Empty;
    public AgentNodeSettings Settings { get; init; } = new();
    /// <summary>The accepted run output (never a rejected output).</summary>
    public JsonElement Output { get; init; }
    /// <summary>Run id, the idempotency scope of number-series allocation.</summary>
    public string RunId { get; init; } = string.Empty;
    /// <summary>A rerun keeps non-empty protected fields and replaces agent-owned tables.</summary>
    public bool IsRerun { get; init; }
}

public sealed record AgentMapWarning(string Path, string Message);

/// <summary>What <see cref="IAgentOutputMapper.BuildAsync"/> produced: the values the engine passes to MoveToNextStepCommand (first run).</summary>
public sealed record AgentMapResult
{
    /// <summary>jsonId -> text value (header fields).</summary>
    public IReadOnlyDictionary<string, string> FormDataFields { get; init; } = new Dictionary<string, string>();
    /// <summary>Table rows in the form's line-item JSON shape, or null.</summary>
    public string? FormLineItemsJson { get; init; }
    public IReadOnlyList<string> SkippedProtected { get; init; } = Array.Empty<string>();
    /// <summary>jsonIds the rerun empties (a derived number whose variant is no longer generated). Empty values are skipped by the ezfb writer, so they are listed here, not in <see cref="FormDataFields"/>.</summary>
    public IReadOnlyList<string> ClearFields { get; init; } = Array.Empty<string>();
    public IReadOnlyList<AgentMapWarning> Warnings { get; init; } = Array.Empty<AgentMapWarning>();
}

public sealed record AgentMapWriteResult(
    IReadOnlyList<string> Written,
    IReadOnlyList<string> SkippedProtected,
    IReadOnlyList<AgentMapWarning> Warnings,
    IReadOnlyList<string>? Cleared = null);

public sealed record AgentFormControlInfo(string ControlJsonId, string Label, string Type, bool Required, bool Calculated, IReadOnlyList<string>? Options);

public sealed record AgentMappingSuggestion(
    IReadOnlyList<AgentMappingEntry> Mapping,
    IReadOnlyList<string> UnmappedOutputPaths,
    IReadOnlyList<AgentFormControlInfo> UnmappedControls);

/// <summary><c>Severity</c>: error | warning. Codes are listed in contracts/agent-builder/dotnet-endpoints.md.</summary>
public sealed record AgentMappingIssue(string Severity, string Code, string Path, string Message);

public interface IAgentOutputMapper
{
    /// <summary>First run: turn the output into the values for the move-next command (nothing is written here).</summary>
    Task<AgentMapResult> BuildAsync(AgentMapRequest request, CancellationToken cancellationToken = default);

    /// <summary>Rerun: write the output to the ticket form without moving the step; protected fields stay.</summary>
    Task<AgentMapWriteResult> WriteAsync(AgentMapRequest request, CancellationToken cancellationToken = default);

    /// <summary>Editor auto-mapping by normalised name from the output schema's properties to the form's controls.</summary>
    Task<AgentMappingSuggestion> SuggestAsync(string formId, JsonElement outputSchema, CancellationToken cancellationToken = default);

    /// <summary>Mapping checks for the editor: unmapped required controls, unknown controls or output paths, invalid table columns.</summary>
    Task<IReadOnlyList<AgentMappingIssue>> ValidateAsync(AgentNodeSettings settings, JsonElement outputSchema, CancellationToken cancellationToken = default);
}
