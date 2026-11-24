using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Org.BouncyCastle.Crypto.Generators;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// Config section <c>Licensing:Signing</c>. Each key is a raw 32-byte Ed25519 key in base64.
/// Only the License Server needs <see cref="LicenseSigningKey.PrivateKey"/>; verifiers need the
/// public keys of every kid ever used, so old keys keep working after rotation.
/// Azure Key Vault replaces the private key here later, behind <see cref="ILicenseSigner"/>.
/// </summary>
public sealed class LicenseSigningOptions
{
    public const string SectionName = "Licensing:Signing";

    /// <summary>kid used for new signatures, e.g. "ezv-2026-01".</summary>
    public string? ActiveKid { get; set; }
    public List<LicenseSigningKey> Keys { get; set; } = [];
}

public sealed class LicenseSigningKey
{
    public string Kid { get; set; } = null!;
    public string PublicKey { get; set; } = null!;
    public string? PrivateKey { get; set; }
}

public interface ILicenseSigner
{
    string ActiveKid { get; }
    /// <summary>Signs the payload and returns a JWS compact token.</summary>
    string Sign(LicensePayload payload);
}

public interface ILicenseVerifier
{
    /// <summary>Checks the signature against a known kid and parses the payload. Spec check 1.</summary>
    LicenseVerifyResult Verify(string token);
}

public sealed record LicenseVerifyResult(bool Ok, LicensePayload? Payload, string? Kid, string? Error)
{
    public static LicenseVerifyResult Fail(string error) => new(false, null, null, error);
}

/// <summary>Ed25519 JWS (compact) signer and verifier. Header: {"alg":"EdDSA","kid":..,"typ":"EZLIC"}.</summary>
public sealed class Ed25519LicenseSigner : ILicenseSigner, ILicenseVerifier
{
    private readonly Dictionary<string, Ed25519PublicKeyParameters> _publicKeys = new(StringComparer.Ordinal);
    private readonly Ed25519PrivateKeyParameters? _privateKey;
    private readonly string? _activeKid;

    public Ed25519LicenseSigner(IOptions<LicenseSigningOptions> options, IHostEnvironment env, ILogger<Ed25519LicenseSigner> logger)
        : this(Resolve(options.Value, env, logger)) { }

    public Ed25519LicenseSigner(LicenseSigningOptions options)
    {
        foreach (var k in options.Keys)
        {
            if (string.IsNullOrWhiteSpace(k.Kid) || string.IsNullOrWhiteSpace(k.PublicKey)) continue;
            _publicKeys[k.Kid] = new Ed25519PublicKeyParameters(Convert.FromBase64String(k.PublicKey), 0);
        }

        var active = options.Keys.FirstOrDefault(k => k.Kid == options.ActiveKid && !string.IsNullOrWhiteSpace(k.PrivateKey));
        if (active != null)
        {
            _privateKey = new Ed25519PrivateKeyParameters(Convert.FromBase64String(active.PrivateKey!), 0);
            var derived = Convert.ToBase64String(_privateKey.GeneratePublicKey().GetEncoded());
            if (derived != active.PublicKey)
                throw new InvalidOperationException($"Licensing:Signing key '{active.Kid}': PublicKey does not match PrivateKey.");
            _activeKid = active.Kid;
        }
    }

    public string ActiveKid => _activeKid ?? throw new InvalidOperationException("Licensing:Signing has no active private key; this server cannot issue license keys.");

    public string Sign(LicensePayload payload)
    {
        var kid = ActiveKid;
        var header = JsonSerializer.SerializeToUtf8Bytes(new { alg = LicenseFormat.Algorithm, kid, typ = LicenseFormat.TokenType });
        var body = JsonSerializer.SerializeToUtf8Bytes(payload, LicenseFormat.Json);
        var signingInput = Base64Url(header) + "." + Base64Url(body);

        var signer = new Ed25519Signer();
        signer.Init(true, _privateKey);
        var input = Encoding.ASCII.GetBytes(signingInput);
        signer.BlockUpdate(input, 0, input.Length);
        return signingInput + "." + Base64Url(signer.GenerateSignature());
    }

    public LicenseVerifyResult Verify(string token)
    {
        var parts = (token ?? "").Trim().Split('.');
        if (parts.Length != 3) return LicenseVerifyResult.Fail("Malformed token.");
        try
        {
            using var header = JsonDocument.Parse(FromBase64Url(parts[0]));
            var root = header.RootElement;
            if (!root.TryGetProperty("alg", out var alg) || alg.GetString() != LicenseFormat.Algorithm)
                return LicenseVerifyResult.Fail("Unsupported algorithm.");
            var kid = root.TryGetProperty("kid", out var k) ? k.GetString() : null;
            if (kid == null || !_publicKeys.TryGetValue(kid, out var pub))
                return LicenseVerifyResult.Fail("Unknown signing key.");

            var verifier = new Ed25519Signer();
            verifier.Init(false, pub);
            var input = Encoding.ASCII.GetBytes(parts[0] + "." + parts[1]);
            verifier.BlockUpdate(input, 0, input.Length);
            if (!verifier.VerifySignature(FromBase64Url(parts[2])))
                return LicenseVerifyResult.Fail("Signature check failed.");

            var payload = JsonSerializer.Deserialize<LicensePayload>(FromBase64Url(parts[1]), LicenseFormat.Json);
            if (payload?.KeyId == null || payload.Binding == null)
                return LicenseVerifyResult.Fail("Payload incomplete.");
            return new LicenseVerifyResult(true, payload, kid, null);
        }
        catch (Exception ex) when (ex is FormatException or JsonException or ArgumentException)
        {
            return LicenseVerifyResult.Fail("Malformed token.");
        }
    }

    /// <summary>New random Ed25519 key pair (base64 raw keys) for config.</summary>
    public static LicenseSigningKey GenerateKey(string kid)
    {
        var gen = new Ed25519KeyPairGenerator();
        gen.Init(new Ed25519KeyGenerationParameters(new SecureRandom()));
        var pair = gen.GenerateKeyPair();
        return new LicenseSigningKey
        {
            Kid = kid,
            PrivateKey = Convert.ToBase64String(((Ed25519PrivateKeyParameters)pair.Private).GetEncoded()),
            PublicKey = Convert.ToBase64String(((Ed25519PublicKeyParameters)pair.Public).GetEncoded()),
        };
    }

    // Development without configured keys: use a throw-away key so the module still runs,
    // and log it so the developer can paste it into appsettings.Development.json.
    private static LicenseSigningOptions Resolve(LicenseSigningOptions o, IHostEnvironment env, ILogger logger)
    {
        if (o.Keys.Any(k => !string.IsNullOrWhiteSpace(k.PublicKey)) || !env.IsDevelopment()) return o;
        var key = GenerateKey("ezv-dev-ephemeral");
        logger.LogWarning(
            "Licensing:Signing not configured; using a throw-away dev key. Keys signed now stop verifying after a restart. " +
            "To keep one, add to appsettings.Development.json: \"Licensing\": {{ \"Signing\": {{ \"ActiveKid\": \"{Kid}\", \"Keys\": [ {{ \"Kid\": \"{Kid}\", \"PublicKey\": \"{Pub}\", \"PrivateKey\": \"{Priv}\" }} ] }} }}",
            key.Kid, key.Kid, key.PublicKey, key.PrivateKey);
        return new LicenseSigningOptions { ActiveKid = key.Kid, Keys = [key] };
    }

    public static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static byte[] FromBase64Url(string s)
    {
        var b = s.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(b.PadRight(b.Length + (4 - b.Length % 4) % 4, '='));
    }
}
