namespace SaaSApp.Api.Options;

/// <summary>
/// The step-by-step help videos (settings wizards) live in a private container of the API's own storage
/// account, <c>EzofisBlobStorage:ConnectionString</c> (no separate connection setting). The API hands
/// signed-in users a short-lived, read-only link to one video at a time (see HelpVideosController).
/// Both values below have defaults, so nothing needs configuring.
/// </summary>
public sealed class HelpVideoOptions
{
    public const string SectionName = "HelpVideos";

    /// <summary>The one container links are made for. Never taken from the request.</summary>
    public string ContainerName { get; set; } = "help-videos";

    /// <summary>How long a link works (minutes, 5 to 720).</summary>
    public int LinkMinutes { get; set; } = 60;
}
