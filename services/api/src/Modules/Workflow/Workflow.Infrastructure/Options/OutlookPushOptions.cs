namespace SaaSApp.Workflow.Infrastructure.Options;

/// <summary>Microsoft Graph new-mail notifications for Outlook mailboxes connected by EZOFIS sign-in.</summary>
public sealed class OutlookPushOptions
{
    public const string SectionName = "OutlookPush";

    /// <summary>
    /// Public https base that Microsoft calls, e.g. <c>https://cloud.ezofis.com</c> (a tunnel when testing on a
    /// laptop). Empty: the scheme and host of <c>EmailIngest:WorkflowWebhookUrl</c>.
    /// </summary>
    public string? PublicBaseUrl { get; set; }

    /// <summary>
    /// Sent in the notification URL (<c>?token=</c>) and as Graph <c>clientState</c>; calls without it are ignored.
    /// Empty: <c>GmailPush:VerificationToken</c>.
    /// </summary>
    public string? VerificationToken { get; set; }
}
