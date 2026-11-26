using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// Checks that an MCP-key call came through the EZOFIS MCP server (design 4.2 step 2). The server sends
/// <c>X-Ezofis-Mcp: v1;ts=&lt;unix seconds&gt;;client=&lt;name&gt;;sig=&lt;hmac&gt;</c> where
/// <c>sig = HMAC-SHA256(key: UTF-8 bytes of Mcp__ServerSecret, message: "ts|client|METHOD|path|key-hash")</c>:
/// <list type="bullet">
/// <item><c>METHOD</c> upper case; <c>path</c> the request path without the query string (for example
/// <c>/api/notifications/5f0c…/read</c>), as sent or percent-decoded;</item>
/// <item><c>key-hash</c> lower-case hex SHA-256 of the full key (the same hash the API stores);</item>
/// <item><c>sig</c> lower-case hex or base64url (no padding); <c>client</c> 1-64 characters of <c>A-Z a-z 0-9 . _ - space</c>;</item>
/// <item><c>ts</c> within <see cref="McpOptions.AttestationWindowSeconds"/> (120) of the API's clock.</item>
/// </list>
/// The previous secret is accepted too while it is rotated.
/// </summary>
public sealed partial class McpAttestation
{
    public const string HeaderName = "X-Ezofis-Mcp";

    private readonly IOptionsMonitor<McpOptions> _options;
    private readonly TimeProvider _clock;

    public McpAttestation(IOptionsMonitor<McpOptions> options, TimeProvider? clock = null)
    {
        _options = options;
        _clock = clock ?? TimeProvider.System;
    }

    /// <summary>The attested client name, or null when the header is missing, malformed, stale or not signed with the secret.</summary>
    public string? Verify(string? header, string method, IEnumerable<string> paths, string keyHash)
    {
        var options = _options.CurrentValue;
        var secrets = new[] { options.ServerSecret, options.ServerSecretPrevious }
            .Where(s => !string.IsNullOrEmpty(s))
            .ToList();
        if (secrets.Count == 0 || !TryParse(header, out var ts, out var client, out var sig))
            return null;

        var now = _clock.GetUtcNow().ToUnixTimeSeconds();
        if (Math.Abs(now - ts) > Math.Max(1, options.AttestationWindowSeconds))
            return null;

        foreach (var path in paths.Where(p => !string.IsNullOrEmpty(p)).Distinct(StringComparer.Ordinal))
        {
            foreach (var secret in secrets)
            {
                var expected = Hmac(secret!, Message(ts, client, method, path, keyHash));
                if (CryptographicOperations.FixedTimeEquals(expected, sig))
                    return client;
            }
        }

        return null;
    }

    /// <summary>The header value for a call (what the MCP server sends). Used by tests and as the reference implementation.</summary>
    public static string Sign(string secret, long ts, string client, string method, string path, string keyHash) =>
        $"v1;ts={ts};client={client};sig={Convert.ToHexString(Hmac(secret, Message(ts, client, method, path, keyHash))).ToLowerInvariant()}";

    public static string Message(long ts, string client, string method, string path, string keyHash) =>
        $"{ts}|{client}|{method.ToUpperInvariant()}|{path}|{keyHash.ToLowerInvariant()}";

    private static byte[] Hmac(string secret, string message) =>
        HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(message));

    private static bool TryParse(string? header, out long ts, out string client, out byte[] sig)
    {
        ts = 0;
        client = "";
        sig = [];
        if (string.IsNullOrWhiteSpace(header) || header.Length > 512)
            return false;

        var parts = header.Split(';', StringSplitOptions.TrimEntries);
        if (parts.Length != 4 || parts[0] != "v1")
            return false;

        string? tsText = null, clientText = null, sigText = null;
        foreach (var part in parts.Skip(1))
        {
            var eq = part.IndexOf('=');
            if (eq <= 0)
                return false;
            var (name, value) = (part[..eq], part[(eq + 1)..]);
            switch (name)
            {
                case "ts": tsText = value; break;
                case "client": clientText = value; break;
                case "sig": sigText = value; break;
                default: return false;
            }
        }

        if (!long.TryParse(tsText, out ts) || clientText is null || !ClientPattern().IsMatch(clientText) || sigText is null)
            return false;
        client = clientText;
        return TryDecodeSignature(sigText, out sig);
    }

    private static bool TryDecodeSignature(string text, out byte[] sig)
    {
        sig = [];
        try
        {
            if (text.Length == 64 && HexPattern().IsMatch(text))
                sig = Convert.FromHexString(text);
            else if (Base64UrlPattern().IsMatch(text))
                sig = Convert.FromBase64String(text.Replace('-', '+').Replace('_', '/').PadRight((text.Length + 3) / 4 * 4, '='));
        }
        catch (FormatException)
        {
            return false;
        }

        return sig.Length == 32;
    }

    [GeneratedRegex("^[A-Za-z0-9._ -]{1,64}$")]
    private static partial Regex ClientPattern();

    [GeneratedRegex("^[0-9a-fA-F]+$")]
    private static partial Regex HexPattern();

    [GeneratedRegex("^[A-Za-z0-9_-]{43}$")]
    private static partial Regex Base64UrlPattern();
}
