namespace SaaSApp.Api.Options;

/// <summary>
/// How the platform authenticates its own AI service when it calls back into the API.
/// <c>ServiceToken</c> (default): the API mints a short-lived signed token, no password login.
/// <c>Pilot</c>: the previous behaviour (log in as the shared pilot user), kept as a rollback switch.
/// </summary>
public sealed class ServiceAuthOptions
{
    public const string SectionName = "ServiceAuth";
    public const string ModeServiceToken = "ServiceToken";
    public const string ModePilot = "Pilot";

    public string Mode { get; set; } = ModeServiceToken;

    /// <summary>Lifetime of a service token. The invoice agent can run for up to 30 minutes, so keep this above that.</summary>
    public int TokenMinutes { get; set; } = 60;

    /// <summary>
    /// Secret the AI service presents (header <c>X-Service-Key</c>) to ask for a service token at
    /// <c>POST /api/internal/service-token</c>. Empty means the endpoint is switched off.
    /// Set it as an environment secret (<c>ServiceAuth__InternalKey</c>); never commit a value.
    /// </summary>
    public string InternalKey { get; set; } = string.Empty;

    public bool UseServiceTokens =>
        !string.Equals(Mode?.Trim(), ModePilot, StringComparison.OrdinalIgnoreCase);
}
