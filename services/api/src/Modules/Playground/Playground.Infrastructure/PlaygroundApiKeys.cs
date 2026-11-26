using System.Security.Cryptography;
using System.Text;

namespace SaaSApp.Playground.Infrastructure;

/// <summary>Creating, hashing and describing playground API keys. Only the hash is ever stored.</summary>
public static class PlaygroundApiKeys
{
    /// <summary>The request header that carries a key.</summary>
    public const string HeaderName = "X-API-Key";

    public const string Prefix = "pg_";

    /// <summary>Prefix of MCP keys (scopes <c>mcp</c> and <c>mcp-read</c>). Lets secret scanning tell them apart.</summary>
    public const string McpPrefix = "ezm_";

    /// <summary>A new random key: <c>pg_</c> + 32 hex characters (128 bits).</summary>
    public static string Generate() =>
        Prefix + Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

    /// <summary>A new random MCP key: <c>ezm_</c> + 40 hex characters (160 bits).</summary>
    public static string GenerateMcp() =>
        McpPrefix + Convert.ToHexString(RandomNumberGenerator.GetBytes(20)).ToLowerInvariant();

    /// <summary>A new key for <paramref name="scope"/>: MCP scopes get an <c>ezm_</c> key, the others a <c>pg_</c> key.</summary>
    public static string GenerateFor(string? scope) =>
        PlaygroundKeyScope.IsMcp(scope) ? GenerateMcp() : Generate();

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

/// <summary>
/// What a key may do. Read-only keys can only use GET, HEAD and OPTIONS. The MCP scopes (<see cref="Mcp"/>,
/// <see cref="McpRead"/>) are checked by the MCP rules of <c>PlaygroundApiKeyMiddleware</c> instead.
/// </summary>
public static class PlaygroundKeyScope
{
    public const string Read = "read";
    public const string ReadWrite = "read-write";

    /// <summary>MCP key, read-write: calls the routes of the MCP route catalogue, only through the EZOFIS MCP server.</summary>
    public const string Mcp = "mcp";

    /// <summary>MCP key, read-only: only routes whose safety class is <c>read</c>.</summary>
    public const string McpRead = "mcp-read";

    /// <summary>
    /// "read-write" (also "write", "readwrite"), "mcp", "mcp-read" or else "read". Unknown values fall back to the safe one.
    /// </summary>
    public static string Normalize(string? scope)
    {
        var value = scope?.Trim().ToLowerInvariant();
        return value switch
        {
            "read-write" or "readwrite" or "write" => ReadWrite,
            Mcp => Mcp,
            McpRead => McpRead,
            _ => Read
        };
    }

    /// <summary>True for the MCP scopes.</summary>
    public static bool IsMcp(string? scope) => Normalize(scope) is Mcp or McpRead;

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
