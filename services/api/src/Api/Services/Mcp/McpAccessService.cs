using System.Collections.Concurrent;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>What an MCP key may do right now: the organization switch, the owner's "Use MCP" permission and the limits.</summary>
public sealed record McpAccess(
    bool OrganizationEnabled,
    bool HasPermission,
    bool ReadOnlyKeys,
    IReadOnlyList<string> ToolsetsAllowed)
{
    public static McpAccess Denied { get; } = new(false, false, true, []);
}

public interface IMcpAccessService
{
    /// <summary>
    /// The organization's MCP settings and the owner's permission for a checked key. Cached per key for
    /// <see cref="McpOptions.AccessCacheSeconds"/> (60 s), so switching MCP off or removing the permission takes effect
    /// within that time (at once on the API instance that saved the change).
    /// </summary>
    Task<McpAccess> GetAsync(PlaygroundKeyPass pass, CancellationToken ct);

    /// <summary>Forget cached answers for an organization (its settings or roles changed).</summary>
    void Invalidate(Guid tenantId);
}

public sealed class McpAccessService : IMcpAccessService
{
    /// <summary>Bumped per organization when its settings change; part of the cache key, so old answers are skipped.</summary>
    private static readonly ConcurrentDictionary<Guid, long> Versions = new();

    private readonly ITenantConnectionStringResolver _connections;
    private readonly IMemoryCache _cache;
    private readonly IOptionsMonitor<McpOptions> _options;
    private readonly ILogger<McpAccessService> _logger;

    public McpAccessService(
        ITenantConnectionStringResolver connections,
        IMemoryCache cache,
        IOptionsMonitor<McpOptions> options,
        ILogger<McpAccessService> logger)
    {
        _connections = connections;
        _cache = cache;
        _options = options;
        _logger = logger;
    }

    public async Task<McpAccess> GetAsync(PlaygroundKeyPass pass, CancellationToken ct)
    {
        var tenantId = pass.Key.TenantId;
        var cacheKey = $"mcp-access:{pass.KeyHash}:{Versions.GetValueOrDefault(tenantId)}";
        if (_cache.TryGetValue(cacheKey, out McpAccess? cached) && cached is not null)
            return cached;

        var access = await LoadAsync(tenantId, pass.Key.Email, ct);
        // A read failure is cached briefly only, so a database hiccup does not lock MCP out for a minute.
        var seconds = ReferenceEquals(access, McpAccess.Denied) ? 5 : Math.Clamp(_options.CurrentValue.AccessCacheSeconds, 5, 300);
        _cache.Set(cacheKey, access, TimeSpan.FromSeconds(seconds));
        return access;
    }

    public void Invalidate(Guid tenantId) => Versions.AddOrUpdate(tenantId, 1, (_, v) => v + 1);

    private async Task<McpAccess> LoadAsync(Guid tenantId, string email, CancellationToken ct)
    {
        var connection = await _connections.GetConnectionStringAsync(tenantId, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return McpAccess.Denied;

        try
        {
            var pooled = TenantConnectionPool.Apply(connection);
            await McpStore.EnsureSchemaAsync(tenantId, pooled, ct);
            var settings = await McpStore.GetSettingsAsync(pooled, ct);
            // No need to look at roles while the organization has MCP off.
            var allowed = settings.Enabled && await McpStore.HasPermissionAsync(pooled, email, ct);
            return new McpAccess(settings.Enabled, allowed, settings.ReadOnlyKeys, settings.ToolsetsAllowed);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Fail closed: an MCP key never works when its organization's settings can't be read.
            _logger.LogWarning(ex, "MCP access could not be read for tenant {TenantId}", tenantId);
            return McpAccess.Denied;
        }
    }
}
