namespace SaaSApp.Api.ErrorCapture;

/// <summary>
/// Settings for sending unhandled-error events to PostHog. App Service settings: POSTHOG__KEY, POSTHOG__HOST, POSTHOG__ENV, POSTHOG__RELEASE.
/// The key is the public PostHog project key (write-only). With no key or no env, nothing is sent and the API behaves as before.
/// </summary>
public sealed class ErrorCaptureOptions
{
    public const string SectionName = "PostHog";

    public string? Key { get; set; }

    public string Host { get; set; } = "https://us.i.posthog.com";

    /// <summary>"prod" or "nonprod". Events with any other value are ignored by the error watch.</summary>
    public string? Env { get; set; }

    /// <summary>Short commit id of the running build, if known.</summary>
    public string? Release { get; set; }

    public bool Enabled => !string.IsNullOrWhiteSpace(Key) && !string.IsNullOrWhiteSpace(Env);
}
