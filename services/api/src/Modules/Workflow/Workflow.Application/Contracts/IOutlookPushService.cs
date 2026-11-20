namespace SaaSApp.Workflow.Application.Contracts;

public sealed record OutlookPushEnableResult(string SubscriptionId, DateTime ExpirationUtc);

/// <summary>
/// Outlook new-mail alerts through Microsoft Graph change notifications, one subscription per connected mailbox.
/// The tenant and mailbox are in the notification URL, so no lookup table is needed.
/// </summary>
public interface IOutlookPushService
{
    /// <summary>Creates the mailbox's Graph subscription, or renews it when it expires soon. Needs the tenant context.</summary>
    Task<OutlookPushEnableResult> EnsureAsync(Guid tenantId, Guid mailboxId, Guid connectorId, CancellationToken cancellationToken = default);

    /// <summary>Removes the mailbox's Graph subscription, if any. Needs the tenant context. Never throws.</summary>
    Task DeleteAsync(Guid tenantId, Guid mailboxId, Guid connectorId, CancellationToken cancellationToken = default);

    /// <summary>A Graph change or lifecycle notification for one mailbox: check it for new mail, renew when needed.</summary>
    Task HandleNotificationAsync(
        Guid tenantId,
        Guid mailboxId,
        string body,
        string? token,
        bool lifecycle,
        CancellationToken cancellationToken = default);
}
