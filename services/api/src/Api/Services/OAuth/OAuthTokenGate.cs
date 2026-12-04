using System.Collections.Concurrent;
using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.OAuth;

/// <summary>What this API instance already knows to be revoked or replaced, so its cached checks are dropped at once.</summary>
public sealed class OAuthRevocations
{
    private readonly ConcurrentDictionary<Guid, long> _versions = new();
    private readonly ConcurrentDictionary<Guid, bool> _revoked = new();

    public void Rotated(Guid grantId) => _versions.AddOrUpdate(grantId, 1, (_, v) => v + 1);
    public void Revoked(Guid grantId) => _revoked[grantId] = true;
    public long Version(Guid grantId) => _versions.GetValueOrDefault(grantId);
    public bool IsRevoked(Guid grantId) => _revoked.ContainsKey(grantId);
}

public interface IOAuthTokenGate
{
    /// <summary>
    /// Checks an access token from <c>X-Mcp-Access-Token</c> and returns a token for its owner, in the shape of a checked
    /// MCP key so the same MCP rules apply. Cached like a key (60 s at most, never past the token's expiry).
    /// </summary>
    Task<PlaygroundKeyCheck> CheckAsync(string accessToken, CancellationToken ct);
}

public sealed class OAuthTokenGate : IOAuthTokenGate
{
    /// <summary>
    /// Prefix of <see cref="PlaygroundKeyPass.KeyHash"/> for a connection: limits and caches follow the connection, not
    /// the token, so a refresh does not reset them. It can never equal the hash of a key.
    /// </summary>
    public const string PassPrefix = "oauth:";

    private const string Invalid = "The access token is not valid or has expired.";

    private readonly OAuthService _oauth;
    private readonly IOAuthStore _store;
    private readonly IOAuthPeople _people;
    private readonly OAuthRevocations _revocations;
    private readonly IMemoryCache _cache;
    private readonly Microsoft.Extensions.Options.IOptionsMonitor<OAuthOptions> _options;

    public OAuthTokenGate(
        OAuthService oauth, IOAuthStore store, IOAuthPeople people, OAuthRevocations revocations, IMemoryCache cache,
        Microsoft.Extensions.Options.IOptionsMonitor<OAuthOptions> options)
    {
        _oauth = oauth;
        _store = store;
        _people = people;
        _revocations = revocations;
        _cache = cache;
        _options = options;
    }

    private sealed record Cached(PlaygroundKeyPass Pass, long Version);

    public static bool IsConnection(PlaygroundKeyPass pass) => pass.KeyHash.StartsWith(PassPrefix, StringComparison.Ordinal);

    public async Task<PlaygroundKeyCheck> CheckAsync(string accessToken, CancellationToken ct)
    {
        if (!_oauth.Enabled || !accessToken.StartsWith(OAuthRules.AccessPrefix, StringComparison.Ordinal) || accessToken.Length > 128)
            return PlaygroundKeyCheck.Fail(Invalid);

        var hash = OAuthRules.Hash(accessToken);
        var cacheKey = "oauth-token:" + hash;
        if (_cache.TryGetValue(cacheKey, out Cached? cached) && cached is not null
            && !_revocations.IsRevoked(cached.Pass.Key.Id) && _revocations.Version(cached.Pass.Key.Id) == cached.Version)
            return new PlaygroundKeyCheck(cached.Pass, null);

        var grant = await _store.FindByAccessHashAsync(hash, ct);
        var now = DateTime.UtcNow;
        if (grant is null || grant.AccessExpiresAtUtc <= now || grant.ExpiresAtUtc <= now
            || grant.Resource != _options.CurrentValue.ResourceUri)
            return PlaygroundKeyCheck.Fail(Invalid);

        var version = _revocations.Version(grant.Id);
        var signIn = await _people.SignInTokenAsync(grant.TenantId, grant.Email, ct);
        if (signIn is null)
            return PlaygroundKeyCheck.Fail(Invalid);

        var key = new PlaygroundApiKeyDto
        {
            Id = grant.Id,
            TenantId = grant.TenantId,
            Email = grant.Email,
            KeyHint = grant.Hint,
            KeyLabel = grant.ClientName,
            Scope = grant.Scope,
            CreatedAtUtc = grant.CreatedAtUtc,
            ExpiresAtUtc = grant.ExpiresAtUtc,
            IsActive = true
        };
        var pass = new PlaygroundKeyPass(key, PassPrefix + grant.Id.ToString("N"), signIn);
        var lifetime = grant.AccessExpiresAtUtc - now;
        _cache.Set(cacheKey, new Cached(pass, version), lifetime < TimeSpan.FromSeconds(60) ? lifetime : TimeSpan.FromSeconds(60));
        // Once a minute at most, because of the cache.
        await _store.TouchAsync(grant.Id, ct);
        return new PlaygroundKeyCheck(pass, null);
    }
}
