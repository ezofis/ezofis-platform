using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>Config section <c>Licensing</c>: server-side secrets that are not signing keys.</summary>
public sealed class LicensingOptions
{
    public const string SectionName = "Licensing";

    /// <summary>Secret pepper for activation-code hashes (base64 or any string, 32+ chars).</summary>
    public string? CodePepper { get; set; }
}

/// <summary>
/// Activation codes (EZV6-XXXX-XXXX-XXXX-XXXX) and their hashes. Only the hash is stored:
/// HMAC-SHA256(pepper, normalised code), so a lookup is a single indexed match.
/// </summary>
public sealed class LicenseCodeService
{
    public const string Prefix = "EZV6";
    // No 0/O, 1/I/L, U: avoids misreads when typed by hand.
    private const string Alphabet = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
    private const int Groups = 4, GroupLength = 4;

    private readonly byte[] _pepper;

    public LicenseCodeService(IOptions<LicensingOptions> options, IHostEnvironment env)
        : this(ResolvePepper(options.Value.CodePepper, env)) { }

    public LicenseCodeService(string pepper)
    {
        if (string.IsNullOrWhiteSpace(pepper) || pepper.Length < 16)
            throw new InvalidOperationException("Licensing:CodePepper must be set (at least 16 characters).");
        _pepper = Encoding.UTF8.GetBytes(pepper);
    }

    public static string Generate()
    {
        var sb = new StringBuilder(Prefix);
        for (var g = 0; g < Groups; g++)
        {
            sb.Append('-');
            for (var i = 0; i < GroupLength; i++)
                sb.Append(Alphabet[RandomNumberGenerator.GetInt32(Alphabet.Length)]);
        }
        return sb.ToString();
    }

    /// <summary>Upper-case, drop spaces and dashes, re-insert dashes. Null when it is not code-shaped.</summary>
    public static string? Normalize(string? input)
    {
        if (string.IsNullOrWhiteSpace(input)) return null;
        var raw = new string(input.Where(char.IsLetterOrDigit).Select(char.ToUpperInvariant).ToArray());
        if (raw.Length != Prefix.Length + Groups * GroupLength || !raw.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        var body = raw[Prefix.Length..];
        if (body.Any(c => !Alphabet.Contains(c))) return null;
        return Prefix + string.Concat(Enumerable.Range(0, Groups).Select(g => "-" + body.Substring(g * GroupLength, GroupLength)));
    }

    public string Hash(string normalizedCode) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(_pepper, Encoding.UTF8.GetBytes(normalizedCode)));

    private static string ResolvePepper(string? configured, IHostEnvironment env) =>
        !string.IsNullOrWhiteSpace(configured) ? configured
        : env.IsDevelopment() ? "ezofis-dev-only-license-code-pepper"
        : throw new InvalidOperationException("Licensing:CodePepper is not configured.");
}

/// <summary>.lic file: the signed token between BEGIN/END lines, wrapped at 64 characters.</summary>
public static class LicenseFile
{
    public const string Begin = "-----BEGIN EZOFIS LICENSE-----";
    public const string End = "-----END EZOFIS LICENSE-----";

    public static string Write(string token)
    {
        var sb = new StringBuilder(Begin).Append('\n');
        for (var i = 0; i < token.Length; i += 64)
            sb.Append(token, i, Math.Min(64, token.Length - i)).Append('\n');
        return sb.Append(End).Append('\n').ToString();
    }

    /// <summary>Token from a .lic file (or a bare token). Null when there is nothing token-shaped.</summary>
    public static string? Read(string? content)
    {
        if (string.IsNullOrWhiteSpace(content)) return null;
        var s = content;
        var b = s.IndexOf(Begin, StringComparison.Ordinal);
        if (b >= 0)
        {
            var e = s.IndexOf(End, b, StringComparison.Ordinal);
            if (e < 0) return null;
            s = s[(b + Begin.Length)..e];
        }
        var token = new string(s.Where(c => !char.IsWhiteSpace(c)).ToArray());
        return token.Count(c => c == '.') == 2 ? token : null;
    }

    public static string FileName(string tenantOrInstall, string keyId) => $"{tenantOrInstall}_{keyId}.lic";
}
