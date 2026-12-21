using SaaSApp.Workflow.Application.Connectors;

namespace SaaSApp.Workflow.Application.Contracts;

public interface IEmailIngestService
{
    Task EnsureSchemaAsync(CancellationToken cancellationToken = default);

    Task<IReadOnlyList<EmailIngestMailboxDto>> ListMailboxesAsync(CancellationToken cancellationToken = default);

    Task<EmailIngestMailboxDto?> GetMailboxAsync(Guid id, CancellationToken cancellationToken = default);

    Task<EmailIngestMailboxDto?> GetMailboxByWorkflowIdAsync(Guid workflowId, CancellationToken cancellationToken = default);

    Task<EmailIngestMailboxDto> CreateMailboxAsync(
        EmailIngestMailboxUpsertRequest request,
        CancellationToken cancellationToken = default);

    Task<EmailIngestMailboxDto?> UpdateMailboxAsync(
        Guid id,
        EmailIngestMailboxUpsertRequest request,
        CancellationToken cancellationToken = default);

    Task<bool> DeleteMailboxAsync(Guid id, CancellationToken cancellationToken = default);

    Task<EmailIngestPollResultDto> PollMailboxAsync(Guid mailboxId, CancellationToken cancellationToken = default);

    /// <summary>Laptop-only test mode: polls the given switched-off local test mailboxes of the current tenant when due.</summary>
    Task<IReadOnlyList<EmailIngestPollResultDto>> PollLocalTestMailboxesAsync(
        IReadOnlyCollection<Guid> mailboxIds, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<EmailIngestPollResultDto>> PollDueMailboxesAsync(CancellationToken cancellationToken = default);

    /// <summary>True when the tenant has at least one enabled, non-deleted email ingest mailbox.</summary>
    Task<bool> HasEnabledMailboxesAsync(CancellationToken cancellationToken = default);

    /// <summary>Saves the mailbox's error so the page shows it (for example new-mail alerts are off); null clears it.</summary>
    Task SetMailboxErrorAsync(Guid mailboxId, string? error, CancellationToken cancellationToken = default);
}
