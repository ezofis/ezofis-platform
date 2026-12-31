using System.Text.Json.Serialization;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Application.Contracts;

public enum LegacyMailboxTableKind
{
    Inbox,
    Sent,
    Completed
}

public sealed record LegacyMailboxListRequest(
    LegacyMailboxTableKind Kind,
    Guid WorkflowId,
    Guid? InstanceId,
    string? TransactionId,
    Guid CurrentUserId,
    int PageNumber = 1,
    int PageSize = 20,
    /// <summary>When true, skips COUNT(*) for faster paging (TotalCount is -1).</summary>
    bool SkipTotal = false,
    /// <summary>
    /// When true, skips the "assigned to CurrentUserId" predicate -- returns the row for any user
    /// as long as it's in this mailbox for this instance. Used by locate-by-instance lookups where
    /// the caller isn't necessarily the ticket's assignee (e.g. viewing a shared report).
    /// </summary>
    bool IgnoreUserFilter = false);

public sealed record LegacyMailboxListResult(
    IReadOnlyList<LegacyMailboxRowDto> Items,
    int TotalCount,
    int PageNumber,
    int PageSize,
    bool TableExists);

public sealed record LegacyMailboxRowDto(
    int Id,
    string? UserId,
    int? GroupId,
    string? WorkflowId,
    string? Name,
    string? WorkflowInstanceId,
    string? ReferenceNumber,
    DateTime? CreatedAtUtc,
    DateTime? StartedAtUtc,
    DateTime? CompletedAtUtc,
    string? Context,
    string? TransactionId,
    string? ActivityId,
    string? RuleId,
    string? StageType,
    string? Stage,
    string? Review,
    DateTime? TransactionCreatedAt,
    string? TransactionCreatedBy,
    string? TransactionCreatedByEmail,
    DateTime? TransactionModifiedAt,
    string? TransactionModifiedBy,
    string? RepositoryId,
    string? ItemId,
    string? FormId,
    string? FormEntryId,
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? FormData,
    string? MlPrediction,
    string? MlCondition,
    string? UserType,
    string? CreatedByName,
    string? LastActionStageType,
    string? LastActionStageName,
    string? LastAction,
    int? CommentsCount,
    int? AttachmentCount,
    string? ActivityUserEmail,
    string? ActivityGroupName,
    string? AgentValidationWorkflowId = null,
    string? AgentResponse = null,
    string? AgentHtml = null,
    /// <summary>Latest QUALIFY_AGENT row from agent_data_validation. Separate from formData.</summary>
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? QualifyAgentResponse = null,
    /// <summary>Latest QUOTE_AGENT row from agent_data_validation. Separate from formData.</summary>
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? QuoteAgentResponse = null,
    /// <summary>Latest CLASSIFICATION_AGENT row from agent_data_validation. Separate from formData.</summary>
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? ClassificationAgentResponse = null,
    /// <summary>Latest OCR row from agent_data_validation. Separate from formData.</summary>
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? OcrAgentResponse = null,
    /// <summary>Latest FTP_AGENT row from agent_data_validation. Separate from formData.</summary>
    [property: JsonConverter(typeof(RawJsonStringConverter))]
    string? FtpAgentResponse = null,
    /// <summary>1 = show verify/approve buttons; 0 = hide. Default 1.</summary>
    int Action = 1,
    /// <summary>Set by the activity lookup: "inbox" or "sent". Omitted on the inbox and sent lists.</summary>
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Mailbox = null,
    /// <summary>
    /// Archive item for <see cref="RepositoryId"/> + <see cref="ItemId"/> (file metadata + repo field columns).
    /// Null when ids are missing or the item is not found.
    /// </summary>
    LegacyMailboxRepositoryItemDto? RepositoryItem = null,
    /// <summary>
    /// true when this row's TransactionCreatedAt (or CreatedAtUtc) falls today (UTC), false otherwise.
    /// Only set by GET /inbox/all-workflows; omitted (null) on the plain inbox/sent/completed lists.
    /// </summary>
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    bool? IsNewToday = null,
    /// <summary>Short AI insight (summary + next action) for the step the ticket is on. Null when none generated yet.</summary>
    WorkflowInsightDto? AiInsight = null,
    /// <summary>
    /// Latest generic Agent Builder result for the ticket (outcome tag, one-line insight, headline amount, reference,
    /// project, party, score), read from workflow.agent_ticket_summary. Omitted from the JSON (null) for tickets that
    /// have none, so legacy tickets serialise exactly as before.
    /// </summary>
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    LegacyMailboxAgentSummaryDto? AgentSummary = null,
    /// <summary>
    /// Designer block id of the step <see cref="Stage"/> / <see cref="StageType"/> describe: the ticket's
    /// current step on the lists that show the current stage. <see cref="ActivityId"/> stays the step this
    /// row was written on (a Sent row keeps the step its user acted on), which drives the row's actions.
    /// </summary>
    string? CurrentActivityId = null,
    /// <summary>User who started the request.</summary>
    string? RequesterUserId = null);

/// <summary>One DTO for the UI: the list-card view of a generic agent result (contract 4.5).</summary>
public sealed record LegacyMailboxAgentSummaryDto(
    string ActivityId,
    string? NodeName,
    string AgentSlug,
    int AgentVersion,
    string RunId,
    /// <summary>succeeded | review | failed | running.</summary>
    string Status,
    /// <summary>QUALIFY | NEEDS_REVIEW | ... Null while running or when failed.</summary>
    string? Outcome,
    string? Insight,
    decimal? HeadlineAmount,
    string? Currency,
    string? ReferenceNo,
    string? Project,
    string? Party,
    decimal? Score,
    DateTime UpdatedAtUtc);

/// <summary>Repository archive item snapshot returned on mailbox rows (raise-ticket / attached file).</summary>
public sealed record LegacyMailboxRepositoryItemDto(
    string? FileName,
    string? FilePath,
    string? FileType,
    int? FileSize,
    IReadOnlyDictionary<string, object?> Fields);

public sealed record LegacyMailboxInstanceCountRequest(
    Guid WorkflowId,
    Guid CurrentUserId);

public sealed record LegacyMailboxInstanceCountResult(
    Guid WorkflowId,
    int InboxCount,
    int SentCount,
    int CompletedCount,
    bool InboxTableExists,
    bool SentTableExists,
    bool CompletedTableExists);

/// <param name="PageSize">0 = unpaged (first <c>UnpagedLimit</c> tickets, the pre-paging behaviour).</param>
public sealed record LegacyMailboxByActivityRequest(
    Guid WorkflowId,
    IReadOnlyList<string> ActivityIds,
    Guid CurrentUserId,
    int PageNumber = 1,
    int PageSize = 0);

public sealed record LegacyMailboxActivityCountItem(string ActivityId, int Count);

public sealed record LegacyMailboxActivityCountResult(
    Guid WorkflowId,
    int FullCount,
    IReadOnlyList<LegacyMailboxActivityCountItem> Items);

public interface IWorkflowLegacyMailboxQueryService
{
    Task<LegacyMailboxListResult> ListAsync(LegacyMailboxListRequest request, CancellationToken cancellationToken = default);

    /// <summary>
    /// Current-stage rows for the given activity ids from inbox, sent, and completed.
    /// A ticket is returned once, on the stage it is on now. Inbox wins over sent when both match.
    /// Completed tickets are included on the workflow success (END) stage.
    /// TotalCount is every matching ticket; Items is only the requested page.
    /// </summary>
    Task<LegacyMailboxListResult> ListByActivityIdsAsync(
        LegacyMailboxByActivityRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>Ticket counts per activity id, using the same current-stage rules as <see cref="ListByActivityIdsAsync"/>.</summary>
    Task<LegacyMailboxActivityCountResult> CountByActivityIdsAsync(
        LegacyMailboxByActivityRequest request,
        CancellationToken cancellationToken = default);

    Task<LegacyMailboxInstanceCountResult> GetInstanceCountsAsync(
        LegacyMailboxInstanceCountRequest request,
        CancellationToken cancellationToken = default);
}
