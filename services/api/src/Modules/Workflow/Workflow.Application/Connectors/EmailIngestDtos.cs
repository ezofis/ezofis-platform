namespace SaaSApp.Workflow.Application.Connectors;

public static class EmailIngestMasterSources
{
    public const string InternalForm = "InternalForm";
    public const string QuickBooks = "QuickBooks";
    /// <summary>PO Master = SAP connector (sample or live). Payload resource becomes SAP.</summary>
    public const string Sap = "SAP";

    /// <summary>
    /// Mailbox connected from the Mail Connect page: every email goes in whole as .eml and the
    /// workflow's email settings decide the tickets. No PO master.
    /// </summary>
    public const string EmailIntake = "EmailIntake";

    public static bool IsEmailIntake(string? source) =>
        string.Equals(source?.Trim(), EmailIntake, StringComparison.OrdinalIgnoreCase);
}

public sealed record EmailIngestMailboxDto(
    Guid Id,
    Guid ConnectorId,
    Guid WorkflowId,
    bool IsEnabled,
    int PollIntervalMinutes,
    string? QueryFilter,
    string MasterSource,
    string? MasterFormId,
    Guid? MasterConnectorId,
    string AttachmentExtensions,
    DateTime? LastPolledAtUtc,
    string? LastError,
    DateTime CreatedAtUtc,
    DateTime? ModifiedAtUtc,
    string? ConnectorName,
    string? ConnectorProviderCode,
    string? ExternalAccountEmail);

public sealed record EmailIngestMailboxUpsertRequest(
    Guid ConnectorId,
    Guid WorkflowId,
    bool IsEnabled = true,
    int PollIntervalMinutes = 0,
    string? QueryFilter = null,
    string MasterSource = EmailIngestMasterSources.InternalForm,
    string? MasterFormId = null,
    Guid? MasterConnectorId = null,
    string? AttachmentExtensions = null);

public sealed record EmailIngestPollResultDto(
    Guid MailboxId,
    int MessagesScanned,
    int AttachmentsStarted,
    int SkippedAlreadyProcessed,
    string? Error);

public sealed record EmailIngestProcessedDto(
    Guid Id,
    Guid MailboxId,
    string ProviderMessageId,
    string AttachmentId,
    Guid? WorkflowInstanceId,
    DateTime ProcessedAtUtc);
