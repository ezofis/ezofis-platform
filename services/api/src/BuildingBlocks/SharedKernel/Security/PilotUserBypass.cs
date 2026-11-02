namespace SaaSApp.SharedKernel.Security;

/// <summary>
/// The transitional rule that treats a user whose email is the pilot address as unrestricted. One decision, used by
/// every service that applies it, so the switch <c>ServiceAuth:AllowPilotEmailBypass</c> turns all of them off together.
/// The signed <c>svc=agents</c> claim is the lasting way to recognise the AI service; this rule goes away with the
/// pilot user.
/// </summary>
public static class PilotUserBypass
{
    public const string ConfigKey = "ServiceAuth:AllowPilotEmailBypass";
    public const string DefaultPilotEmail = "pilot@ezofis.com";

    /// <summary>The switch's value: on unless it is explicitly set to false (a missing or unreadable value is on).</summary>
    public static bool IsEnabled(string? configured) => !bool.TryParse(configured?.Trim(), out var value) || value;

    /// <summary>The pilot address to compare with: the configured one, or the default.</summary>
    public static string ResolvePilotEmail(string? configured) =>
        string.IsNullOrWhiteSpace(configured) ? DefaultPilotEmail : configured.Trim();

    /// <summary>True when the bypass is on and <paramref name="email"/> is the pilot address (ignoring case and spaces).</summary>
    public static bool Applies(string? email, string? pilotEmail, bool bypassEnabled) =>
        bypassEnabled
        && !string.IsNullOrWhiteSpace(pilotEmail)
        && string.Equals(email?.Trim(), pilotEmail.Trim(), StringComparison.OrdinalIgnoreCase);
}
