namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Parent→child request links (sub-workflows). Storage is per-tenant (workflow.sub_process_links).</summary>
public interface IWorkflowSubProcessService
{
    /// <summary>Links a child request to its parent. Repeating the same link is a no-op.</summary>
    /// <exception cref="ArgumentException">The link is invalid.</exception>
    /// <exception cref="UnauthorizedAccessException">The user can't access one of the workflows.</exception>
    /// <exception cref="KeyNotFoundException">One of the requests doesn't exist.</exception>
    /// <exception cref="InvalidOperationException">The link conflicts with an existing one.</exception>
    Task<WorkflowSubProcessLinkDto> LinkAsync(
        Guid tenantId, Guid userId, WorkflowSubProcessLinkDto link, CancellationToken cancellationToken = default);

    /// <summary>True when the request is already linked as another request's sub-process.</summary>
    Task<bool> IsSubProcessAsync(
        Guid tenantId, Guid workflowId, Guid processId, CancellationToken cancellationToken = default);

    /// <summary>The request's parent link (workflow id, request id), with no access check; null when it has none.</summary>
    Task<(Guid WorkflowId, Guid ProcessId)?> FindParentAsync(
        Guid tenantId, Guid workflowId, Guid processId, CancellationToken cancellationToken = default);

    /// <summary>The request's child links (workflow id, request id, when linked, UTC), oldest first, with no access check.</summary>
    Task<IReadOnlyList<(Guid WorkflowId, Guid ProcessId, DateTime LinkedAtUtc)>> GetChildLinksAsync(
        Guid tenantId, Guid workflowId, Guid processId, CancellationToken cancellationToken = default);

    /// <summary>Children of a request, limited to workflows the user can access.</summary>
    Task<IReadOnlyList<WorkflowSubProcessRowDto>> GetChildrenAsync(
        Guid tenantId, Guid userId, Guid workflowId, Guid processId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Children of many requests of one workflow in a single call (the inbox list), keyed by parent
    /// process id. Parents without children are left out. Limited to workflows the user can access.
    /// </summary>
    Task<IReadOnlyDictionary<Guid, IReadOnlyList<WorkflowSubProcessRowDto>>> GetChildrenBatchAsync(
        Guid tenantId, Guid userId, Guid workflowId, IReadOnlyCollection<Guid> processIds, CancellationToken cancellationToken = default);

    /// <summary>The request's parent as a list of zero or one, limited to workflows the user can access.</summary>
    Task<IReadOnlyList<WorkflowMainProcessDto>> GetParentAsync(
        Guid tenantId, Guid userId, Guid workflowId, Guid processId, CancellationToken cancellationToken = default);
}

public sealed record WorkflowSubProcessLinkDto(
    Guid MainWorkflowId,
    Guid MainProcessId,
    Guid SubWorkflowId,
    Guid SubProcessId);

/// <summary>A child request. Field names match the V5 <c>GET workflow/subWorkflow</c> rows the web app maps.</summary>
public sealed record WorkflowSubProcessRowDto(
    Guid SubProcessId,
    Guid SubWorkflowId,
    string SubWorkflowName,
    string RequestNo,
    int FlowStatus,
    string? Stage,
    string? LastAction,
    DateTime? RaisedAt,
    long? Duration,
    string? RaisedBy = null,
    IReadOnlyList<WorkflowSubProcessPreviewFieldDto>? Preview = null);

/// <summary>One of the child request's own form values, for the inbox preview line.</summary>
public sealed record WorkflowSubProcessPreviewFieldDto(string Label, string Value);

/// <summary>A parent request. Field names match the V5 <c>GET workflow/getDetailsforMainworkflow</c> rows.</summary>
public sealed record WorkflowMainProcessDto(
    Guid ProcessId,
    Guid WorkflowId,
    string WorkflowName,
    string RequestNo,
    int FlowStatus);
