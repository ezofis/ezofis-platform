using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Signed, expiring links to one repository item's file, for Python agents. The link is
/// <c>{RepositoryStorage:AgentFileBaseUrl}/storage/signed/{token}</c>; the token carries tenant, repository, item and
/// expiry, signed with HMAC-SHA256 (key <c>RepositoryStorage:LinkSigningKey</c>, else <c>EzofisAuth:SigningKey</c>).
/// </summary>
internal sealed class RepositoryAgentFileLinks : IRepositoryAgentFileLinks
{
    internal static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(30);

    private readonly IConfiguration _configuration;
    private readonly IRepositoryItemQueryService _items;
    private readonly ILogger<RepositoryAgentFileLinks> _logger;

    public RepositoryAgentFileLinks(
        IConfiguration configuration,
        IRepositoryItemQueryService items,
        ILogger<RepositoryAgentFileLinks> logger)
    {
        _configuration = configuration;
        _items = items;
        _logger = logger;
    }

    public async Task<string?> ForAgentAsync(
        Guid tenantId,
        Guid? repositoryId,
        Guid? itemId,
        string? storedPath,
        CancellationToken cancellationToken = default)
    {
        if (repositoryId is not { } repoId || itemId is not { } id || repoId == Guid.Empty || id == Guid.Empty)
            return storedPath;

        if (!await IsOutsideEzofisAsync(tenantId, repoId, id, cancellationToken))
            return storedPath;

        var baseUrl = AgentFileBaseUrl(_configuration);
        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            _logger.LogError(
                "Item {ItemId} is in cloud storage but neither RepositoryStorage:AgentFileBaseUrl nor EZOFIS_API_BASE is set; the agent gets the stored path and cannot read it.",
                id);
            return storedPath;
        }

        return $"{baseUrl}/storage/signed/{CreateToken(tenantId, repoId, id, DateTimeOffset.UtcNow.Add(Lifetime))}";
    }

    /// <summary>
    /// The API base URL as the agents reach it. <c>RepositoryStorage:AgentFileBaseUrl</c> when set, else
    /// <c>EZOFIS_API_BASE</c>: the agents' own setting, which they only accept signed links under. On the Azure
    /// stamps every container shares the App Settings, so the API sees the agents' value there.
    /// </summary>
    internal static string? AgentFileBaseUrl(IConfiguration configuration)
    {
        foreach (var key in new[] { "RepositoryStorage:AgentFileBaseUrl", "EZOFIS_API_BASE" })
        {
            var value = configuration[key]?.Trim().TrimEnd('/');
            if (!string.IsNullOrWhiteSpace(value))
                return value;
        }

        return null;
    }

    public async Task<bool> IsOutsideEzofisAsync(Guid tenantId, Guid repositoryId, Guid itemId, CancellationToken cancellationToken = default)
    {
        var item = await _items.GetItemAsync(repositoryId, tenantId, itemId, cancellationToken);
        return item != null && !StorageRef.From(item.StorageProviderCode).IsEzofis;
    }

    internal string CreateToken(Guid tenantId, Guid repositoryId, Guid itemId, DateTimeOffset expiresAt)
    {
        var payload = JsonSerializer.SerializeToUtf8Bytes(new TokenBody(tenantId, repositoryId, itemId, expiresAt.ToUnixTimeSeconds()));
        var body = Base64Url(payload);
        return $"{body}.{Base64Url(Sign(body))}";
    }

    public bool TryReadToken(string token, out RepositoryAgentFileToken? file)
    {
        file = null;
        if (string.IsNullOrWhiteSpace(token))
            return false;

        var dot = token.IndexOf('.');
        if (dot <= 0 || dot == token.Length - 1)
            return false;

        var body = token[..dot];
        byte[] signature;
        byte[] payload;
        try
        {
            signature = FromBase64Url(token[(dot + 1)..]);
            payload = FromBase64Url(body);
        }
        catch (FormatException)
        {
            return false;
        }

        if (!CryptographicOperations.FixedTimeEquals(signature, Sign(body)))
            return false;

        TokenBody? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<TokenBody>(payload);
        }
        catch (JsonException)
        {
            return false;
        }

        if (parsed == null)
            return false;
        var expires = DateTimeOffset.FromUnixTimeSeconds(parsed.E);
        if (expires < DateTimeOffset.UtcNow)
            return false;

        file = new RepositoryAgentFileToken(parsed.T, parsed.R, parsed.I, expires);
        return true;
    }

    private byte[] Sign(string body)
    {
        var key = _configuration["RepositoryStorage:LinkSigningKey"];
        if (string.IsNullOrWhiteSpace(key))
            key = _configuration["EzofisAuth:SigningKey"];
        if (string.IsNullOrWhiteSpace(key))
            throw new InvalidOperationException("Configure RepositoryStorage:LinkSigningKey or EzofisAuth:SigningKey.");

        // Domain-separated from other uses of the same signing key.
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes("ezofis-repository-file-link:" + key));
        return hmac.ComputeHash(Encoding.ASCII.GetBytes(body));
    }

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] FromBase64Url(string value)
    {
        var s = value.Replace('-', '+').Replace('_', '/');
        s = s.PadRight(s.Length + (4 - s.Length % 4) % 4, '=');
        return Convert.FromBase64String(s);
    }

    private sealed record TokenBody(Guid T, Guid R, Guid I, long E);
}
