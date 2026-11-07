namespace SaaSApp.Api.Options;

/// <summary>
/// How the API reaches the document viewer host (the WOPI host next to Collabora, see services/office-viewer).
/// <c>BaseUrl</c> is its public address, for example https://ezofis-vm.canadacentral.cloudapp.azure.com:9443.
/// <c>ApiKey</c> is this environment's caller key (the viewer's <c>VIEWER_API_KEYS</c> entry). Empty means uploads answer 503.
/// Set the key as an environment secret (<c>Viewer__ApiKey</c>); never commit a value.
/// </summary>
public sealed class ViewerOptions
{
    public const string SectionName = "Viewer";

    public string BaseUrl { get; set; } = string.Empty;

    public string ApiKey { get; set; } = string.Empty;

    public int TimeoutSeconds { get; set; } = 120;
}
