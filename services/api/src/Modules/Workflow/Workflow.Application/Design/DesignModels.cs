using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace SaaSApp.Workflow.Application.Design;

// Step-level workflow design (contracts/workflows/design-api.md, MCP design 9.1). The wire format is snake_case.

/// <summary>One person, group or form field a step goes to.</summary>
public sealed record DesignAssignee(
    [property: JsonPropertyName("kind")] string? Kind,
    [property: JsonPropertyName("id")] string? Id = null,
    [property: JsonPropertyName("field")] string? Field = null);

public sealed record DesignStart(
    [property: JsonPropertyName("kind")] string? Kind,
    [property: JsonPropertyName("form_id")] string? FormId = null,
    [property: JsonPropertyName("repository_id")] string? RepositoryId = null);

public sealed record DesignNewWorkflowRequest(
    [property: JsonPropertyName("name")] string? Name,
    [property: JsonPropertyName("description")] string? Description = null,
    [property: JsonPropertyName("start")] DesignStart? Start = null);

public sealed record DesignStepAddRequest(
    [property: JsonPropertyName("type")] string? Type,
    [property: JsonPropertyName("name")] string? Name,
    [property: JsonPropertyName("after_step_id")] string? AfterStepId,
    [property: JsonPropertyName("way_out")] string? WayOut = null,
    [property: JsonPropertyName("settings")] JsonElement? Settings = null,
    [property: JsonPropertyName("assignees")] List<DesignAssignee>? Assignees = null);

public sealed record DesignStepUpdateRequest(
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("settings")] JsonElement? Settings = null);

public sealed record DesignStepMoveRequest(
    [property: JsonPropertyName("after_step_id")] string? AfterStepId,
    [property: JsonPropertyName("way_out")] string? WayOut = null);

public sealed record DesignConnectRequest(
    [property: JsonPropertyName("from_step_id")] string? FromStepId,
    [property: JsonPropertyName("way_out")] string? WayOut,
    [property: JsonPropertyName("to_step_id")] string? ToStepId);

public sealed record DesignAssigneesRequest(
    [property: JsonPropertyName("assignees")] List<DesignAssignee>? Assignees,
    [property: JsonPropertyName("policy")] string? Policy = null,
    [property: JsonPropertyName("escalate_after_hours")] int? EscalateAfterHours = null,
    [property: JsonPropertyName("escalate_to")] List<DesignAssignee>? EscalateTo = null);

/// <summary>One change for <c>validate</c>: <c>op</c> plus the same fields as the route that would make it.</summary>
public sealed record DesignChange(
    [property: JsonPropertyName("op")] string? Op,
    [property: JsonPropertyName("step_id")] string? StepId = null,
    [property: JsonPropertyName("connection_id")] string? ConnectionId = null,
    [property: JsonPropertyName("type")] string? Type = null,
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("after_step_id")] string? AfterStepId = null,
    [property: JsonPropertyName("from_step_id")] string? FromStepId = null,
    [property: JsonPropertyName("to_step_id")] string? ToStepId = null,
    [property: JsonPropertyName("way_out")] string? WayOut = null,
    [property: JsonPropertyName("settings")] JsonElement? Settings = null,
    [property: JsonPropertyName("assignees")] List<DesignAssignee>? Assignees = null,
    [property: JsonPropertyName("policy")] string? Policy = null,
    [property: JsonPropertyName("reconnect")] bool? Reconnect = null);

public sealed record DesignValidateRequest([property: JsonPropertyName("changes")] List<DesignChange>? Changes = null);

public sealed record DesignSample(
    [property: JsonPropertyName("fields")] Dictionary<string, JsonElement>? Fields = null,
    [property: JsonPropertyName("decisions")] Dictionary<string, string>? Decisions = null);

public sealed record DesignPreviewRequest([property: JsonPropertyName("sample")] DesignSample? Sample = null);

/// <summary>A check result. <c>Severity</c> is <c>error</c> (blocks publishing) or <c>warning</c>.</summary>
public sealed record DesignIssue(string? StepId, string Code, string Text, string Fix, string Severity = "error")
{
    public JsonObject ToJson() => new() { ["step_id"] = StepId, ["code"] = Code, ["text"] = Text, ["fix"] = Fix, ["severity"] = Severity };

    public static JsonArray ToJson(IEnumerable<DesignIssue> issues) => new(issues.Select(i => (JsonNode)i.ToJson()).ToArray());
}

/// <summary>An operation that cannot be applied: nothing is stored.</summary>
public sealed class DesignRefusedException(string message, string path = "operation", int status = 422, string error = "invalid") : Exception(message)
{
    public string Path { get; } = path;
    public int Status { get; } = status;
    public string Error { get; } = error;
}

/// <summary>People and groups of the organization, and how many requests of a workflow are open.</summary>
public interface IWorkflowDesignDirectory
{
    /// <summary>Each value is a user id or e-mail address. Values that match nobody are left out.</summary>
    Task<IReadOnlyDictionary<string, DesignPrincipal>> FindUsersAsync(IReadOnlyCollection<string> idsOrEmails, CancellationToken cancellationToken = default);

    /// <summary>Each value is a group id or name. Values that match no group are left out.</summary>
    Task<IReadOnlyDictionary<string, DesignPrincipal>> FindGroupsAsync(IReadOnlyCollection<string> idsOrNames, CancellationToken cancellationToken = default);

    Task<int?> CountOpenRequestsAsync(Guid workflowId, CancellationToken cancellationToken = default);
}

public sealed record DesignPrincipal(Guid Id, string Name);
