using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.Playground;

/// <summary>A checked playground key and a short-lived EZOFIS token for its owner.</summary>
public sealed record PlaygroundKeyPass(PlaygroundApiKeyDto Key, string KeyHash, string AccessToken);

/// <summary>Either a <see cref="Pass"/> or an <see cref="Error"/> message that is safe to show the caller.</summary>
public sealed record PlaygroundKeyCheck(PlaygroundKeyPass? Pass, string? Error)
{
    public static PlaygroundKeyCheck Fail(string error) => new(null, error);
}

public interface IPlaygroundKeyGate
{
    /// <summary>
    /// Checks an <c>X-API-Key</c> value (known, active, not expired, owner can still sign in) and returns a token
    /// for the owner. Results are cached for <c>Playground:KeyCacheSeconds</c> (default 60), so a revoked key or a
    /// changed role takes effect within that time.
    /// </summary>
    Task<PlaygroundKeyCheck> CheckAsync(string apiKey, CancellationToken cancellationToken = default);

    /// <summary>Runs <paramref name="work"/> in a new scope with the tenant database of <paramref name="tenantId"/> selected.</summary>
    Task<T> InTenantAsync<T>(Guid tenantId, Func<IServiceProvider, string, Task<T>> work, CancellationToken cancellationToken = default);

    /// <summary>Writes one usage row. Failures are logged, never thrown.</summary>
    Task RecordUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs, CancellationToken cancellationToken = default);

    /// <summary>Writes one usage row of an MCP key, with the tool and the attested client. Failures are logged, never thrown.</summary>
    Task RecordMcpUsageAsync(PlaygroundKeyPass pass, string method, string endpoint, int statusCode, long durationMs,
        string? tool, string? client, CancellationToken cancellationToken = default) =>
        RecordUsageAsync(pass, method, endpoint, statusCode, durationMs, cancellationToken);
}

public sealed class PlaygroundKeyGate : IPlaygroundKeyGate
{
    private const string InvalidKey = "Invalid API key.";

    private readonly IPlaygroundApiKeyService _keys;
    private readonly ITenantConnectionStringResolver _connections;
    private readonly IServiceScopeFactory _scopes;
    private readonly IMemoryCache _cache;
    private readonly TimeSpan _cacheTime;
    private readonly ILogger<PlaygroundKeyGate> _logger;

    public PlaygroundKeyGate(
        IPlaygroundApiKeyService keys,
        ITenantConnectionStringResolver connections,
        IServiceScopeFactory scopes,
        IMemoryCache cache,
        IConfiguration configuration,
        ILogger<PlaygroundKeyGate> logger)
    {
        _keys = keys;
        _connections = connections;
        _scopes = scopes;
        _cache = cache;
        _logger = logger;
        var seconds = configuration.GetValue<int?>("Playground:KeyCacheSeconds") ?? 60;
        _cacheTime = TimeSpan.FromSeconds(Math.Clamp(seconds, 5, 300));
    }

    public async Task<PlaygroundKeyCheck> CheckAsync(string apiKey, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(apiKey))
            return PlaygroundKeyCheck.Fail("X-API-Key header is empty.");

        var hash = PlaygroundApiKeys.Hash(apiKey);
        var cacheKey = "playground-key:" + hash;
        if (_cache.TryGetValue(cacheKey, out PlaygroundKeyCheck? cached) && cached is not null)
            return cached;

        var result = await CheckUncachedAsync(apiKey, hash, cancellationToken);
        // Failures are cached too (for less time), so one bad key can't turn into a database query per call.
        _cache.Set(cacheKey, result, result.Pass is null ? _cacheTime / 2 : _cacheTime);
        return result;
    }

    private async Task<PlaygroundKeyCheck> CheckUncachedAsync(string apiKey, string hash, CancellationToken cancellationToken)
    {
        var route = await _keys.FindRouteAsync(apiKey, cancellationToken);
        if (route is null)
            return PlaygroundKeyCheck.Fail(InvalidKey);

        var connection = await _connections.GetConnectionStringAsync(route.TenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connection))
            return PlaygroundKeyCheck.Fail(InvalidKey);

        var key = await _keys.GetByApiKeyAsync(route.TenantId, connection, apiKey, cancellationToken);
        if (key is null || !key.IsActive)
            return PlaygroundKeyCheck.Fail(InvalidKey);
        if (key.IsExpired)
            return PlaygroundKeyCheck.Fail("This API key has expired. Create a new one in the playground.");

        try
        {
            var login = await InTenantAsync(key.TenantId, (sp, _) =>
                sp.GetRequiredService<IEzofisAuthService>().IssueApiKeyAccessTokenAsync(key.TenantId, key.Email, cancellationToken),
                cancellationToken);
            return new PlaygroundKeyCheck(new PlaygroundKeyPass(key, hash, login.AccessToken), null);
        }
        catch (UnauthorizedAccessException ex)
        {
            return PlaygroundKeyCheck.Fail(ex.Message);
        }
    }

    public async Task<T> InTenantAsync<T>(
        Guid tenantId,
        Func<IServiceProvider, string, Task<T>> work,
        CancellationToken cancellationToken = default)
    {
        var connection = await _connections.GetConnectionStringAsync(tenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(connection))
            throw new UnauthorizedAccessException("Organization not found or inactive.");

        // A fresh scope, so the tenant database is chosen before anything (UsersDbContext) is created in it.
        // Like the background jobs, set both the database and the organization: the request itself has no
        // X-Tenant-Id or token yet, and the tenant query filters need an organization id.
        await using var scope = _scopes.CreateAsyncScope();
        var pooled = TenantConnectionPool.Apply(connection);
        scope.ServiceProvider.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(pooled);
        scope.ServiceProvider.GetRequiredService<JobExecutionContext>().Set(tenantId, Guid.Empty);
        return await work(scope.ServiceProvider, pooled);
    }

    public Task RecordUsageAsync(
        PlaygroundKeyPass pass,
        string method,
        string endpoint,
        int statusCode,
        long durationMs,
        CancellationToken cancellationToken = default) =>
        RecordMcpUsageAsync(pass, method, endpoint, statusCode, durationMs, null, null, cancellationToken);

    public async Task RecordMcpUsageAsync(
        PlaygroundKeyPass pass,
        string method,
        string endpoint,
        int statusCode,
        long durationMs,
        string? tool,
        string? client,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var key = pass.Key;
            var connection = await _connections.GetConnectionStringAsync(key.TenantId, cancellationToken);
            if (string.IsNullOrWhiteSpace(connection))
            {
                _logger.LogWarning("Playground usage row not written: no connection for tenant {TenantId}", key.TenantId);
                return;
            }

            await _keys.RecordUsageAsync(
                key.TenantId,
                TenantConnectionPool.Apply(connection),
                new RecordPlaygroundApiUsageRequest(key.Id, key.KeyHint, key.Email, endpoint, method, statusCode, durationMs, tool, client),
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Playground usage row not written for key {KeyId}", pass.Key.Id);
        }
    }
}
