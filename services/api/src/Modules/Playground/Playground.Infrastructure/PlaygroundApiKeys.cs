using System.Security.Cryptography;
using System.Text;

namespace SaaSApp.Playground.Infrastructure;

/// <summary>Creating, hashing and describing playground API keys. Only the hash is ever stored.</summary>
public static class PlaygroundApiKeys
{
    /// <summary>The request header that carries a key.</summary>
    public const string HeaderName = "X-API-Key";

    public const string Prefix = "pg_";

    /// <summary>A new random key: <c>pg_</c> + 32 hex characters (128 bits).</summary>
    public static string Generate() =>
        Prefix + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

    /// <summary>Lower-case hex SHA-256 of the key. Matches Postgres <c>encode(sha256(convert_to(key, 'UTF8')), 'hex')</c>.</summary>
    public static string Hash(string apiKey) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(apiKey.Trim()))).ToLowerInvariant();

    /// <summary>A safe-to-show hint, e.g. <c>pg_8f3…c91e</c>. Matches the SQL backfill for older keys.</summary>
    public static string Hint(string apiKey)
    {
        var key = apiKey.Trim();
        return key.Length <= 10 ? "••••" : key[..6] + "…" + key[^4..];
    }
}

/// <summary>What a key may do. Read-only keys can only use GET, HEAD and OPTIONS.</summary>
public static class PlaygroundKeyScope
{
    public const string Read = "read";
    public const string ReadWrite = "read-write";

    /// <summary>"read-write" (also "write", "readwrite") or else "read". Unknown values fall back to the safe one.</summary>
    public static string Normalize(string? scope)
    {
        var value = scope?.Trim().ToLowerInvariant();
        return value is "read-write" or "readwrite" or "write" ? ReadWrite : Read;
    }

    public static bool Allows(string scope, string httpMethod) =>
        Normalize(scope) == ReadWrite
        || HttpMethods.IsRead(httpMethod);

    private static class HttpMethods
    {
        public static bool IsRead(string method) =>
            string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase)
            || string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase)
            || string.Equals(method, "OPTIONS", StringComparison.OrdinalIgnoreCase);
    }
}
