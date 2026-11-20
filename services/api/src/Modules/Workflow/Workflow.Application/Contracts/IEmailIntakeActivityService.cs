namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// Admin report of what happened to each email that reached a workflow through Email intake (MailOwl, WatchFox
/// or webhook), read from the <c>status.json</c> file kept next to each <c>email.eml</c>. Nothing is stored in a
/// database: a report reads only the day folders inside the chosen range, so the range is limited.
/// </summary>
public interface IEmailIntakeActivityService
{
    /// <summary>Longest range one report may cover, so it stays quick.</summary>
    const int MaxDays = 31;

    /// <summary>
    /// Emails received between <paramref name="fromUtc"/> and <paramref name="toUtc"/>, newest first, for one
    /// workflow or, when <paramref name="workflowId"/> is null, for every workflow of the tenant.
    /// </summary>
    Task<IReadOnlyList<EmailIntakeActivityItem>> ListAsync(
        Guid tenantId,
        Guid? workflowId,
        DateTime fromUtc,
        DateTime toUtc,
        CancellationToken cancellationToken = default);

    /// <summary>The full status file of one email (as JSON text), or null when it is not found.</summary>
    Task<string?> GetDetailJsonAsync(
        Guid tenantId,
        Guid workflowId,
        string folder,
        CancellationToken cancellationToken = default);

    /// <summary>The original email (.eml) of one email, or null when it is not found.</summary>
    Task<byte[]?> GetEmlAsync(
        Guid tenantId,
        Guid workflowId,
        string folder,
        CancellationToken cancellationToken = default);
}

/// <summary>One row of the Email activity report.</summary>
/// <param name="Folder">The email's folder; used to open its details or its .eml.</param>
/// <param name="Status">Overall result, for example "Tickets created" or "Skipped (no ticket)".</param>
/// <param name="TicketsCreated">Tickets that were started for this email.</param>
/// <param name="TicketsTotal">Tickets planned for this email (created, waiting or failed).</param>
public sealed record EmailIntakeActivityItem(
    string Folder,
    Guid WorkflowId,
    DateTime ReceivedAtUtc,
    string? From,
    string? Subject,
    string? Mailbox,
    string? Source,
    string Status,
    string? Decision,
    string? Error,
    int Attachments,
    int TicketsCreated,
    int TicketsTotal);
