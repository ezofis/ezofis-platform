namespace SaaSApp.Api.Services.OAuth;

/// <summary>
/// OAuth browser sign-in for MCP (section <c>Mcp:OAuth</c>, App Settings <c>Mcp__OAuth__…</c>; design 4.6). Off by
/// default. It needs <c>Mcp__Enabled</c> too, and both addresses: they are never taken from the request's Host header.
/// </summary>
public sealed class OAuthOptions
{
    public const string SectionName = "Mcp:OAuth";

    public bool Enabled { get; set; }

    /// <summary>The authorization server's address: the web app's public origin, without a path.</summary>
    public string? Issuer { get; set; }

    /// <summary>The MCP resource tokens are bound to, for example <c>https://mcp.ezofis.com/mcp</c>.</summary>
    public string? Resource { get; set; }

    public int AccessTokenMinutes { get; set; } = 60;

    /// <summary>How long a connection lasts from the consent. Refreshing does not extend it.</summary>
    public int ConnectionDays { get; set; } = 30;

    public int CodeSeconds { get; set; } = 120;

    /// <summary>Client registrations per hour on one API instance, from one address and in total.</summary>
    public int RegistrationsPerHourPerSource { get; set; } = 20;

    public int RegistrationsPerHour { get; set; } = 200;

    /// <summary>The configured issuer without a trailing slash, or null when it is not a usable origin.</summary>
    public string? IssuerOrigin =>
        Parse(Issuer) is { } u && u.AbsolutePath == "/" && u.Query.Length == 0 ? u.GetLeftPart(UriPartial.Authority) : null;

    public string? ResourceUri => Parse(Resource) is { Query.Length: 0 } ? Resource!.Trim().TrimEnd('/') : null;

    public bool Configured => Enabled && IssuerOrigin is not null && ResourceUri is not null;

    private static Uri? Parse(string? value) =>
        Uri.TryCreate(value?.Trim(), UriKind.Absolute, out var u)
        && u.Fragment.Length == 0 && u.UserInfo.Length == 0
        && (u.Scheme == Uri.UriSchemeHttps || (u.Scheme == Uri.UriSchemeHttp && u.IsLoopback))
            ? u
            : null;
}
