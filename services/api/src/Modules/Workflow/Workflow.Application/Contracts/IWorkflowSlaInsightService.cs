using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>SLA preview for the workflow settings, and a ticket's SLA timers / history.</summary>
public interface IWorkflowSlaInsightService
{
    /// <summary>
    /// Runs the Advanced rules (unsaved settings) against sample form values with the same rule and
    /// business-hours code as the runtime. Throws <see cref="InvalidOperationException"/> for invalid settings.
    /// </summary>
    Task<WorkflowSlaPreviewResult> PreviewAsync(WorkflowSlaPreviewRequest request, CancellationToken cancellationToken = default);

    /// <summary>The ticket's SLA timers (pending, fired, cancelled, failed) and its Advanced evaluation, oldest first.</summary>
    Task<WorkflowSlaHistoryResult> GetHistoryAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default);

    /// <summary>Every place a workflow of this tenant uses an SLA form, for the Forms and Entries pages.</summary>
    Task<IReadOnlyList<WorkflowSlaFormUsageRow>> GetFormUsageAsync(CancellationToken cancellationToken = default);

    /// <summary>Which workflows of this tenant have a response SLA (on a stage) and / or a resolution SLA.</summary>
    Task<IReadOnlyList<WorkflowSlaOverviewRow>> GetOverviewAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// What the workflow's SLAs did: each request's SLA timers (response per stage, resolution) and the
    /// emails / SMS they sent, newest first.
    /// </summary>
    Task<WorkflowSlaReportResult> GetReportAsync(Guid workflowId, CancellationToken cancellationToken = default);

    /// <summary>The same report for one request only (its SLA timeline).</summary>
    Task<WorkflowSlaReportResult> GetInstanceReportAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Running and triggered SLA timers of the given requests (at most 200), for the countdown on the
    /// request list. Cancelled timers (met in time) are left out.
    /// </summary>
    Task<IReadOnlyList<WorkflowSlaLiveTimer>> GetLiveAsync(
        IReadOnlyList<WorkflowSlaLiveRequest> requests,
        CancellationToken cancellationToken = default);
}

public sealed record WorkflowSlaLiveRequest(Guid WorkflowId, Guid InstanceId);

/// <summary>One running (pending) or triggered (fired) SLA timer of a request.</summary>
public sealed record WorkflowSlaLiveTimer(
    Guid WorkflowId,
    Guid InstanceId,
    /// <summary>response | resolution.</summary>
    string Scope,
    /// <summary>The stage (block id) of a response SLA; null for resolution.</summary>
    string? ActivityId,
    string SlaName,
    string? Kind,
    DateTime DueAtUtc,
    /// <summary>pending | fired.</summary>
    string Status);

public sealed record WorkflowSlaOverviewRow(Guid WorkflowId, bool Response, bool Resolution);

/// <summary>One email or SMS an SLA timer sent (or is still sending).</summary>
public sealed record WorkflowSlaReportMessage(
    string Channel,
    string? RecipientName,
    string Address,
    string Status,
    DateTime CreatedAtUtc,
    DateTime? SentAtUtc,
    string? Error);

/// <summary>One SLA timer of a request: the SLA it got, when it was due, what happened and what it sent.</summary>
public sealed record WorkflowSlaReportRow(
    long TimerId,
    Guid InstanceId,
    string? RequestNo,
    string? RequestTitle,
    DateTime? RequestCreatedAtUtc,
    string SlaName,
    string? Kind,
    DateTime DueAtUtc,
    string Status,
    DateTime? ProcessedAtUtc,
    string? Outcome,
    IReadOnlyList<WorkflowSlaReportMessage> Messages);

public sealed record WorkflowSlaReportStage(string StageId, string StageName, IReadOnlyList<WorkflowSlaReportRow> Rows);

public sealed record WorkflowSlaReportResult(
    bool ResponseConfigured,
    bool ResolutionConfigured,
    /// <summary>True when the workflow names requests by a title field (settings › Request Title).</summary>
    bool UsesRequestTitle,
    IReadOnlyList<WorkflowSlaReportStage> ResponseStages,
    IReadOnlyList<WorkflowSlaReportRow> Resolution);

public sealed record WorkflowSlaPreviewRequest(
    WorkflowSlaConfigurationDto? SlaSettings,
    WorkflowSlaSettingsDto? BusinessHours,
    Dictionary<string, string>? FormValues,
    DateTime? CreatedAtUtc);

public sealed record WorkflowSlaPreviewTarget(
    string RuleId,
    string RuleName,
    string EntryId,
    string EntryName,
    string? Response,
    DateTime? ResponseDueUtc,
    string? Resolution,
    DateTime? ResolutionDueUtc,
    IReadOnlyList<string> NotifyUsers,
    IReadOnlyList<string> EscalationUsers,
    string? BreachAction);

public sealed record WorkflowSlaPreviewResult(
    DateTime CreatedAtUtc,
    string? TimeZone,
    bool BusinessHours,
    IReadOnlyList<WorkflowSlaPreviewTarget> Targets,
    IReadOnlyList<string> Log,
    IReadOnlyList<string> Errors);

public sealed record WorkflowSlaTimerRow(
    long Id,
    string Scope,
    string RuleId,
    DateTime DueAtUtc,
    string Status,
    int Attempts,
    DateTime? ProcessedAtUtc,
    string? Outcome,
    string? SnapshotJson);

public sealed record WorkflowSlaHistoryResult(
    IReadOnlyList<WorkflowSlaTimerRow> Timers,
    DateTime? EvaluatedAtUtc,
    bool? Matched,
    string? EvaluationJson);
