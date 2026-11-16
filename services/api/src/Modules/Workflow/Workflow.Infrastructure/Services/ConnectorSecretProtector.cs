using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Encrypts connector secrets (OAuth access/refresh tokens, provider client secrets) at rest with AES-256-GCM.
/// Key: <c>ConnectorSecrets:Key</c> (base64, 32 bytes) — the same value on the API and the Hangfire worker
/// (an app setting / Key Vault reference). Old keys for reading only: <c>ConnectorSecrets:PreviousKeys</c>.
/// <para>
/// Stored form: <c>enc:v1:</c> + base64(nonce[12] | tag[16] | ciphertext). Values without that prefix are
/// plain text from before encryption and are read as they are, so existing connectors keep working; they are
/// written back encrypted on their next token refresh. With no key configured nothing is encrypted (as before).
/// </para>
/// </summary>
public sealed class ConnectorSecretProtector
{
    public const string Prefix = "enc:v1:";
    private const int NonceSize = 12;
    private const int TagSize = 16;

    private readonly byte[]? _key;
    private readonly IReadOnlyList<byte[]> _readKeys;
    private readonly ILogger<ConnectorSecretProtector> _logger;
    private int _warnedMissingKey;

    public ConnectorSecretProtector(IConfiguration configuration, ILogger<ConnectorSecretProtector> logger)
    {
        _logger = logger;
        _key = ParseKey(configuration["ConnectorSecrets:Key"], "ConnectorSecrets:Key");

        var readKeys = new List<byte[]>();
        if (_key != null)
            readKeys.Add(_key);
        foreach (var child in configuration.GetSection("ConnectorSecrets:PreviousKeys").GetChildren())
        {
            var previous = ParseKey(child.Value, $"ConnectorSecrets:PreviousKeys:{child.Key}");
            if (previous != null)
                readKeys.Add(previous);
        }
        _readKeys = readKeys;
    }

    /// <summary>True when a key is configured and new values are written encrypted.</summary>
    public bool IsEnabled => _key != null;

    public static bool IsProtected(string? value) =>
        value != null && value.StartsWith(Prefix, StringComparison.Ordinal);

    /// <summary>Encrypts <paramref name="plainText"/>; returns it unchanged when no key is configured.</summary>
    public string? Protect(string? plainText)
    {
        if (string.IsNullOrEmpty(plainText) || IsProtected(plainText))
            return plainText;

        if (_key == null)
        {
            if (Interlocked.Exchange(ref _warnedMissingKey, 1) == 0)
                _logger.LogWarning("ConnectorSecrets:Key is not configured; connector tokens are stored without encryption.");
            return plainText;
        }

        var plain = Encoding.UTF8.GetBytes(plainText);
        var payload = new byte[NonceSize + TagSize + plain.Length];
        var nonce = payload.AsSpan(0, NonceSize);
        var tag = payload.AsSpan(NonceSize, TagSize);
        var cipher = payload.AsSpan(NonceSize + TagSize);
        RandomNumberGenerator.Fill(nonce);

        using var aes = new AesGcm(_key, TagSize);
        aes.Encrypt(nonce, plain, cipher, tag);
        return Prefix + Convert.ToBase64String(payload);
    }

    /// <summary>Decrypts a stored value; plain (pre-encryption) values are returned as they are.</summary>
    public string? Unprotect(string? stored)
    {
        if (string.IsNullOrEmpty(stored) || !IsProtected(stored))
            return stored;

        byte[] payload;
        try
        {
            payload = Convert.FromBase64String(stored[Prefix.Length..]);
        }
        catch (FormatException)
        {
            throw new InvalidOperationException("Stored connector secret is malformed.");
        }

        if (payload.Length < NonceSize + TagSize)
            throw new InvalidOperationException("Stored connector secret is malformed.");

        var nonce = payload.AsSpan(0, NonceSize);
        var tag = payload.AsSpan(NonceSize, TagSize);
        var cipher = payload.AsSpan(NonceSize + TagSize);
        var plain = new byte[cipher.Length];

        foreach (var key in _readKeys)
        {
            try
            {
                using var aes = new AesGcm(key, TagSize);
                aes.Decrypt(nonce, cipher, tag, plain);
                return Encoding.UTF8.GetString(plain);
            }
            catch (AuthenticationTagMismatchException)
            {
                // try the next key
            }
        }

        throw new InvalidOperationException(
            "A connector secret could not be decrypted. Check ConnectorSecrets:Key (and PreviousKeys) on this server.");
    }

    private byte[]? ParseKey(string? base64, string settingName)
    {
        if (string.IsNullOrWhiteSpace(base64))
            return null;

        byte[] key;
        try
        {
            key = Convert.FromBase64String(base64.Trim());
        }
        catch (FormatException)
        {
            throw new InvalidOperationException($"{settingName} must be base64 (32 bytes for AES-256).");
        }

        if (key.Length != 32)
            throw new InvalidOperationException($"{settingName} must be 32 bytes (AES-256); got {key.Length}.");
        return key;
    }
}
