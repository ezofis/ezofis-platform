using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.OAuth;

/// <summary>Token shapes, PKCE, redirect addresses and scopes. Pure rules, no storage.</summary>
public static partial class OAuthRules
{
    /// <summary>Access tokens. Opaque on purpose: they can never pass as an EZOFIS sign-in token (JWT).</summary>
    public const string AccessPrefix = "ezo_";

    public const string RefreshPrefix = "ezr_";
    public const string CodePrefix = "ezc_";
    public const string ClientPrefix = "ezapp_";

    public const int MaxRedirectUris = 5;
    public const int MaxRedirectLength = 512;
    public const int MaxStateLength = 1024;

    public static string NewSecret(string prefix) =>
        prefix + Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();

    public static string Hash(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    public static bool IsChallenge(string? challenge) => challenge is not null && ChallengePattern().IsMatch(challenge);

    /// <summary>PKCE S256: base64url(SHA-256(verifier)) equals the challenge. <c>plain</c> is not supported.</summary>
    public static bool VerifyPkce(string? verifier, string challenge)
    {
        if (verifier is null || !VerifierPattern().IsMatch(verifier))
            return false;
        return CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(Challenge(verifier)), Encoding.ASCII.GetBytes(challenge));
    }

    public static string Challenge(string verifier) =>
        Convert.ToBase64String(SHA256.HashData(Encoding.ASCII.GetBytes(verifier))).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>
    /// An address a client may register: https, or http on this computer (localhost, 127.0.0.1, [::1]). No fragment, no
    /// user name, no wildcard, no other scheme.
    /// </summary>
    public static bool IsAllowedRedirectUri(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > MaxRedirectLength)
            return false;
        if (value.Any(c => c <= ' ' || c >= 127 || c is '\\' or '*' or '#'))
            return false;
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.UserInfo.Length != 0)
            return false;
        if (uri.Scheme == Uri.UriSchemeHttps)
            return value.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && uri.Host.Length > 0;
        return value.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && IsLoopbackHost(uri.Host);
    }

    /// <summary>
    /// The exact registered address. Only for an address on this computer may the port differ (RFC 8252 7.3): command
    /// line clients listen on a new port each time.
    /// </summary>
    public static bool RedirectMatches(IEnumerable<string> registered, string? requested)
    {
        if (!IsAllowedRedirectUri(requested))
            return false;
        var wanted = new Uri(requested!);
        return registered.Any(r =>
            string.Equals(r, requested, StringComparison.Ordinal)
            || (Uri.TryCreate(r, UriKind.Absolute, out var u)
                && u.Scheme == Uri.UriSchemeHttp && wanted.Scheme == Uri.UriSchemeHttp
                && IsLoopbackHost(u.Host) && string.Equals(u.Host, wanted.Host, StringComparison.OrdinalIgnoreCase)
                && u.PathAndQuery == wanted.PathAndQuery));
    }

    private static bool IsLoopbackHost(string host) => host is "localhost" or "127.0.0.1" or "[::1]";

    /// <summary>
    /// The scopes the person may choose from for a requested <c>scope</c> value: asking for <c>mcp-read</c> alone never
    /// gets write access; asking for nothing (or only scopes unknown to us) offers both.
    /// </summary>
    public static IReadOnlyList<string> OfferedScopes(string? scope)
    {
        var asked = (scope ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var write = asked.Contains(PlaygroundKeyScope.Mcp);
        var read = asked.Contains(PlaygroundKeyScope.McpRead);
        return read && !write
            ? [PlaygroundKeyScope.McpRead]
            : [PlaygroundKeyScope.McpRead, PlaygroundKeyScope.Mcp];
    }

    /// <summary>A client's self-chosen name, cut to printable text (it is shown on the consent page and in logs).</summary>
    public static string CleanClientName(string? name)
    {
        var clean = new string((name ?? "").Where(c => char.IsLetterOrDigit(c) || c is ' ' or '.' or '_' or '-' or '(' or ')').ToArray()).Trim();
        if (clean.Length == 0)
            return "Unnamed app";
        return clean.Length > 60 ? clean[..60] : clean;
    }

    [GeneratedRegex("^[A-Za-z0-9_-]{43}$")]
    private static partial Regex ChallengePattern();

    [GeneratedRegex("^[A-Za-z0-9._~-]{43,128}$")]
    private static partial Regex VerifierPattern();
}
