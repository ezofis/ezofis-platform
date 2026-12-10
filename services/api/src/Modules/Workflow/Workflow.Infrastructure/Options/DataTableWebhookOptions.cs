namespace SaaSApp.Workflow.Infrastructure.Options;

/// <summary>Webhooks that let a connection push changes into synced tables (Settings › Tables).</summary>
public sealed class DataTableWebhookOptions
{
    public const string SectionName = "DataTableWebhooks";

    /// <summary>
    /// QuickBooks webhook "Verifier Token" from the Intuit developer app (Webhooks tab). Intuit signs each
    /// call with it (header <c>intuit-signature</c>); empty turns the QuickBooks webhook off.
    /// </summary>
    public string? QuickBooksVerifierToken { get; set; }
}
