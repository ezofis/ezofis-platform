namespace SaaSApp.Repository.Application.Contracts;

/// <summary>What a retention policy does to a matched document.</summary>
public static class RetentionActions
{
    /// <summary>Do nothing. Still claims the document, so rules below it do not touch it (first match wins).</summary>
    public const string NoAction = "no_action";
    /// <summary>Hide: sets <c>archived_at_utc</c>; the document leaves lists and search and can be unhidden.</summary>
    public const string Archive = "archive";
    /// <summary>Move to the 30-day bin.</summary>
    public const string SoftDelete = "soft_delete";
    /// <summary>Remove the file and row for good. Always needs admin approval.</summary>
    public const string PermanentDelete = "permanent_delete";

    public static readonly IReadOnlyList<string> All = new[] { NoAction, Archive, SoftDelete, PermanentDelete };
}

public static class RetentionDurationUnits
{
    public const string Days = "days";
    public const string Months = "months";
    public const string Years = "years";

    public static readonly IReadOnlyList<string> All = new[] { Days, Months, Years };

    /// <summary>Whole days: a month is 30 days, a year 365 (decision D3).</summary>
    public static int ToDays(int value, string unit) => unit switch
    {
        Days => value,
        Months => value * 30,
        Years => value * 365,
        _ => throw new ArgumentOutOfRangeException(nameof(unit), unit, "Unknown duration unit.")
    };
}

public static class RetentionMatchTypes
{
    public const string All = "all";
    public const string Any = "any";
}

public static class RetentionOperators
{
    public const string EqualsOp = "equals";
    public const string NotEquals = "not_equals";
    public const string Contains = "contains";
    public const string GreaterThan = "greater_than";
    public const string LessThan = "less_than";

    public static readonly IReadOnlyList<string> Text = new[] { EqualsOp, NotEquals, Contains };
    public static readonly IReadOnlyList<string> Ordered = new[] { EqualsOp, NotEquals, GreaterThan, LessThan };
    public static readonly IReadOnlyList<string> All = new[] { EqualsOp, NotEquals, Contains, GreaterThan, LessThan };
}

/// <summary>
/// Keys for the date a policy measures age from, and for condition fields. A folder field is
/// <c>field:&lt;RepositoryFieldId&gt;</c>, so renaming the field does not break the policy.
/// </summary>
public static class RetentionSourceKeys
{
    public const string Uploaded = "system:uploaded";
    public const string LastActivity = "system:last_activity";
    public const string Status = "system:status";
    public const string Owner = "system:owner";
    public const string FileType = "system:file_type";
    public const string FieldPrefix = "field:";

    public static string Field(Guid fieldId) => FieldPrefix + fieldId.ToString("D");

    public static bool TryParseField(string? key, out Guid fieldId)
    {
        fieldId = Guid.Empty;
        return key != null
            && key.StartsWith(FieldPrefix, StringComparison.Ordinal)
            && Guid.TryParse(key[FieldPrefix.Length..], out fieldId);
    }
}

public sealed record RetentionConditionDto(string Field, string Op, string Value);

public sealed record RetentionPolicyDto(
    Guid Id,
    Guid RepositoryId,
    string Name,
    string? Description,
    string TriggerSource,
    int DurationValue,
    string DurationUnit,
    string Action,
    string MatchType,
    IReadOnlyList<RetentionConditionDto> Conditions,
    bool RequireApproval,
    bool NotifyOwner,
    bool IsEnabled,
    int SortOrder,
    bool AiGenerated,
    DateTime CreatedAtUtc,
    DateTime? ModifiedAtUtc);

public sealed record RetentionPolicyUpsertRequest(
    string Name,
    string? Description,
    string TriggerSource,
    int DurationValue,
    string DurationUnit,
    string Action,
    string MatchType,
    IReadOnlyList<RetentionConditionDto>? Conditions,
    bool RequireApproval,
    bool NotifyOwner,
    bool IsEnabled = true,
    bool AiGenerated = false);

public sealed record RetentionSetEnabledRequest(bool IsEnabled);

public sealed record RetentionReorderRequest(IReadOnlyList<Guid> PolicyIds);

/// <summary>A date a policy can measure age from. <c>SuggestedRole</c> = effective | expiry | null, guessed from the field name.</summary>
public sealed record RetentionTriggerSourceDto(string Key, string Label, string Kind, string? SuggestedRole);

/// <summary>A field a condition can test. <c>DataType</c> = text | number | date; <c>Options</c> lists known values when there are some.</summary>
public sealed record RetentionConditionFieldDto(
    string Key,
    string Label,
    string DataType,
    IReadOnlyList<string> Operators,
    IReadOnlyList<string> Options);

public sealed record RetentionSourcesDto(
    IReadOnlyList<RetentionTriggerSourceDto> TriggerSources,
    IReadOnlyList<RetentionConditionFieldDto> ConditionFields);

/// <summary>Thrown for a policy that fails validation; the API returns 400 with the messages.</summary>
public sealed class RetentionValidationException : Exception
{
    public RetentionValidationException(IReadOnlyList<string> errors)
        : base(string.Join(" ", errors)) => Errors = errors;

    public IReadOnlyList<string> Errors { get; }
}

/// <summary>What the next run would do to a matched document.</summary>
public static class RetentionOutcomes
{
    /// <summary>Claimed by a No Action rule: left alone, and shielded from the rules below.</summary>
    public const string NoAction = "no_action";
    public const string Held = "held";
    public const string NeedsApproval = "needs_approval";
    public const string WouldApply = "would_apply";
}

/// <summary>
/// Preview body. Empty = the folder's saved, enabled policies (the "next run"). With <c>Policy</c> = a draft from
/// the wizard, evaluated in its place among the saved policies (replacing <c>PolicyId</c> when editing, at the
/// bottom when new); only the documents the draft would claim are returned.
/// </summary>
public sealed record RetentionPreviewRequest(
    RetentionPolicyUpsertRequest? Policy = null,
    Guid? PolicyId = null,
    int Limit = 100);

public sealed record RetentionPreviewRow(
    Guid ItemId,
    string? FileName,
    Guid PolicyId,
    string PolicyName,
    string Action,
    string Outcome,
    DateOnly? TriggerDate,
    int AgeDays);

public sealed record RetentionPreviewResult(
    DateOnly EvaluatedOn,
    int Total,
    IReadOnlyList<RetentionPreviewRow> Rows,
    IReadOnlyList<string> Warnings);

public interface IRetentionPreviewService
{
    Task<RetentionPreviewResult> PreviewAsync(Guid repositoryId, Guid tenantId, RetentionPreviewRequest request, CancellationToken cancellationToken = default);
}

public static class RetentionApprovalStatuses
{
    public const string Pending = "pending";
    /// <summary>Approved permanent delete: the document is in the bin, due for purge on the next daily run.</summary>
    public const string Approved = "approved";
    /// <summary>Approved and carried out (hide or bin).</summary>
    public const string Done = "done";
    public const string Rejected = "rejected";
    /// <summary>Released without a decision: the policy was deleted, the document was put on hold or changed.</summary>
    public const string Cancelled = "cancelled";
}

public sealed record RetentionApprovalDto(
    Guid Id,
    Guid RepositoryId,
    string? RepositoryName,
    Guid ItemId,
    string? ItemName,
    Guid PolicyId,
    string? PolicyName,
    string Action,
    string Status,
    DateTime RequestedAtUtc,
    Guid? DecidedBy,
    DateTime? DecidedAtUtc,
    string? DecisionNote);

public sealed record RetentionDecisionRequest(string? Note = null);

public sealed record RetentionBulkDecisionRequest(IReadOnlyList<Guid> Ids, string Decision, string? Note = null);

/// <summary>Result of one approve/reject. <c>Outcome</c> = done | approved | rejected | cancelled, with the reason in <c>Message</c>.</summary>
public sealed record RetentionDecisionResult(Guid ApprovalId, string Outcome, string? Message);

public sealed record RetentionLegalHoldRequest(bool On, string? Reason = null);

/// <summary>A document that retention has hidden or put in the bin. <c>State</c> = hidden | bin.</summary>
public sealed record RetentionStoredItemDto(
    Guid ItemId,
    string? FileName,
    string State,
    DateTime Since,
    DateTime? PurgeAfterUtc,
    int? DaysLeft,
    bool LegalHold,
    Guid? PolicyId = null,
    string? PolicyName = null,
    DateTime? UploadedAtUtc = null,
    /// <summary>A few of the document's own values (e.g. "Proseware Inc · INV-1010") so same-name files can be told apart.</summary>
    string? Summary = null);

/// <summary>One metadata value of a document, with the field's label.</summary>
public sealed record RetentionFieldValueDto(string Label, string Value);

/// <summary>
/// What an admin sees before unarchiving, restoring or deleting a document: who uploaded it and when, its size and
/// its own metadata values. <c>State</c> = active | archived | bin.
/// </summary>
public sealed record RetentionItemDetailsDto(
    Guid ItemId,
    string? FileName,
    string? FileType,
    long? FileSize,
    string State,
    DateTime? UploadedAtUtc,
    string? UploadedBy,
    DateTime? Since,
    int? DaysLeft,
    bool LegalHold,
    bool HasFile,
    string? PolicyName,
    IReadOnlyList<RetentionFieldValueDto> Fields);

/// <summary>One document a run touched. <c>Event</c> is the audit event (hidden, trashed, queued, dry_run_match, purged, …).</summary>
public sealed record RetentionRunItemDto(Guid? ItemId, string? ItemName, string Event, DateTime AtUtc);

/// <summary>What one policy did in one run: how many documents and which ones. No policy = permanent removal.</summary>
public sealed record RetentionRunPolicyDto(Guid? PolicyId, string? PolicyName, int Count, IReadOnlyList<RetentionRunItemDto> Items);

/// <summary>
/// One retention run in a folder, built from its audit rows. <c>Kind</c> = sweep | manual | purge (null when the run
/// record was replaced by a later run the same day).
/// </summary>
public sealed record RetentionRunDto(
    Guid RunId,
    string? Kind,
    bool DryRun,
    DateTime StartedAtUtc,
    DateTime EndedAtUtc,
    int Total,
    IReadOnlyList<RetentionRunPolicyDto> Policies);

public sealed record RetentionItemStateDto(Guid ItemId, bool LegalHold, bool RetentionExempt, bool Hidden, bool InBin);

public sealed record RetentionAuditEntryDto(
    long Id,
    Guid RepositoryId,
    Guid? ItemId,
    string? ItemName,
    Guid? PolicyId,
    string? PolicyName,
    Guid? RunId,
    string Event,
    Guid? ActorUserId,
    string ActorKind,
    bool DryRun,
    string? DetailsJson,
    DateTime CreatedAtUtc);

public sealed record RetentionAuditPage(int Page, int PageSize, int Total, IReadOnlyList<RetentionAuditEntryDto> Entries);

public interface IRetentionApprovalService
{
    Task<IReadOnlyList<RetentionApprovalDto>> ListAsync(Guid tenantId, string? status, Guid? repositoryId, CancellationToken cancellationToken = default);
    Task<RetentionDecisionResult?> ApproveAsync(Guid tenantId, Guid approvalId, Guid? userId, string? note, CancellationToken cancellationToken = default);
    Task<RetentionDecisionResult?> RejectAsync(Guid tenantId, Guid approvalId, Guid? userId, string? note, CancellationToken cancellationToken = default);
}

public interface IRetentionItemService
{
    /// <summary>Read-only: never adds columns. A folder retention never touched reports no hold and nothing hidden.</summary>
    Task<RetentionItemStateDto?> GetStateAsync(Guid repositoryId, Guid tenantId, Guid itemId, CancellationToken cancellationToken = default);
    Task<RetentionItemStateDto?> SetLegalHoldAsync(Guid repositoryId, Guid tenantId, Guid itemId, bool on, string? reason, Guid? userId, CancellationToken cancellationToken = default);
    Task<RetentionItemStateDto?> UnhideAsync(Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default);
    Task<RetentionItemStateDto?> RestoreAsync(Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<RetentionStoredItemDto>> ListHiddenAndBinAsync(Guid repositoryId, Guid tenantId, string? kind, CancellationToken cancellationToken = default);
    Task<RetentionAuditPage> ListAuditAsync(Guid repositoryId, Guid tenantId, Guid? itemId, int page, int pageSize, CancellationToken cancellationToken = default);
    /// <summary>Details of one document, also when archived or in the bin (admin retention screens).</summary>
    Task<RetentionItemDetailsDto?> GetDetailsAsync(Guid repositoryId, Guid tenantId, Guid itemId, CancellationToken cancellationToken = default);
    /// <summary>The folder's latest runs, newest first, each grouped by policy with the documents it touched.</summary>
    Task<IReadOnlyList<RetentionRunDto>> ListRunsAsync(Guid repositoryId, Guid tenantId, int take, CancellationToken cancellationToken = default);
}

/// <summary>
/// What one tenant's retention run did. <c>Status</c> = done | skipped (another instance already ran today, or the
/// tenant has never used retention) | failed.
/// </summary>
public sealed record RetentionRunSummary(
    Guid? RunId,
    string Status,
    bool DryRun,
    int Folders,
    int Hidden,
    int Trashed,
    int Queued,
    int Held,
    int NoAction,
    int DryRunMatches,
    int Skipped,
    int Purged,
    int PurgeSkipped,
    int PurgeFailed,
    int NoticesSent,
    IReadOnlyList<string> Warnings,
    string? Message = null);

public sealed record RetentionManualRunRequest(bool DryRun = true);

/// <summary>
/// "Delete permanently" on one archived or binned document, now. Outcome = purged | held | skipped | not_found |
/// failed | disabled (Retention:PurgeEnabled is off), with the reason in Message.
/// </summary>
public interface IRetentionDeleteNowService
{
    Task<RetentionDecisionResult> DeleteNowAsync(Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default);
}

/// <summary>Runs retention for the current tenant now (admin, when <c>Retention:AllowManualRun</c> is on).</summary>
public interface IRetentionManualRunService
{
    Task<RetentionRunSummary> RunNowAsync(Guid tenantId, bool dryRun, Guid? userId, CancellationToken cancellationToken = default);
}

public interface IRetentionPolicyService
{
    Task<IReadOnlyList<RetentionPolicyDto>> ListAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default);
    Task<RetentionPolicyDto?> GetAsync(Guid repositoryId, Guid tenantId, Guid policyId, CancellationToken cancellationToken = default);
    Task<RetentionPolicyDto> CreateAsync(Guid repositoryId, Guid tenantId, RetentionPolicyUpsertRequest request, Guid? userId, CancellationToken cancellationToken = default);
    Task<RetentionPolicyDto?> UpdateAsync(Guid repositoryId, Guid tenantId, Guid policyId, RetentionPolicyUpsertRequest request, Guid? userId, CancellationToken cancellationToken = default);
    Task<RetentionPolicyDto?> SetEnabledAsync(Guid repositoryId, Guid tenantId, Guid policyId, bool isEnabled, Guid? userId, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<RetentionPolicyDto>> ReorderAsync(Guid repositoryId, Guid tenantId, IReadOnlyList<Guid> policyIds, Guid? userId, CancellationToken cancellationToken = default);
    Task<bool> DeleteAsync(Guid repositoryId, Guid tenantId, Guid policyId, Guid? userId, CancellationToken cancellationToken = default);
    Task<RetentionSourcesDto> GetSourcesAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Distinct values already stored in this folder for a condition field (plus the field's own options),
    /// filtered by <paramref name="search"/> (contains, case-insensitive), for the type-ahead in the wizard.
    /// </summary>
    Task<IReadOnlyList<string>> GetValuesAsync(Guid repositoryId, Guid tenantId, string field, string? search, int limit, CancellationToken cancellationToken = default);
}

/// <summary>
/// Ask the AI to draft a policy for a folder. <c>Mode</c> = suggest (from the field names, for <c>Action</c> when given)
/// | prompt (from the admin's sentence in <c>Prompt</c>). <c>FolderName</c> is only shown to the model.
/// </summary>
public sealed record RetentionAiDraftRequest(
    string? Mode = "suggest",
    string? Action = null,
    string? Prompt = null,
    string? FolderName = null,
    string? Locale = null,
    int MaxDrafts = 1);

/// <summary>One AI draft, already checked against the folder. It is never saved by the AI and arrives turned off.</summary>
public sealed record RetentionAiDraft(RetentionPolicyUpsertRequest Policy, string Reason, double Confidence, int MatchCount);

public sealed record RetentionAiDraftResult(IReadOnlyList<RetentionAiDraft> Drafts, string? Question, IReadOnlyList<string> Warnings)
{
    /// <summary>Tokens the AI used for these drafts, for the credit charge; never sent to the browser.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public AiTokenUsage? Usage { get; init; }
}

/// <summary>Thrown when AI drafting is turned off or the agents service cannot answer; the API returns 503.</summary>
/// <summary>Restore was asked for a document a person binned: restore only covers what retention binned, so nothing changed.</summary>
public sealed class RetentionNotRestorableException()
    : Exception("This document was moved to the bin by a person, not by retention, so it can't be restored here. Nothing was changed.");

public sealed class RetentionAiUnavailableException : Exception
{
    public RetentionAiUnavailableException(string message) : base(message) { }
}

public interface IRetentionAiService
{
    Task<RetentionAiDraftResult> DraftAsync(Guid repositoryId, Guid tenantId, Guid? userId, RetentionAiDraftRequest request, CancellationToken cancellationToken = default);
}

