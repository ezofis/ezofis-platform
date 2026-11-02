using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Catalog.Persistence;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Api.Services;

/// <summary>
/// Logs in as the tenant pilot user and caches JWT per tenant for AP Agent callbacks.
/// </summary>
public sealed class TenantPilotTokenService : IApAgentPilotAuthProvider, IServiceAuthTokenProvider
{
    private const int RefreshSkewSeconds = 120;

    private readonly TenantPilotUserOptions _pilotOptions;
    private readonly ServiceAuthOptions _serviceAuth;
    private readonly IServiceTokenIssuer _serviceTokens;
    private readonly ApAgentOptions _apAgentOptions;
    private readonly IEzofisAuthService _authService;
    private readonly ITenantPilotUserProvisioningService _pilotProvisioning;
    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;
    private readonly IMemoryCache _cache;
    private readonly ILogger<TenantPilotTokenService> _logger;

    public TenantPilotTokenService(
        IOptions<TenantPilotUserOptions> pilotOptions,
        IOptions<ServiceAuthOptions> serviceAuth,
        IServiceTokenIssuer serviceTokens,
        IOptions<ApAgentOptions> apAgentOptions,
        IEzofisAuthService authService,
        ITenantPilotUserProvisioningService pilotProvisioning,
        IDbContextFactory<CatalogDbContext> catalogFactory,
        IMemoryCache cache,
        ILogger<TenantPilotTokenService> logger)
    {
        _pilotOptions = pilotOptions.Value;
        _serviceAuth = serviceAuth.Value;
        _serviceTokens = serviceTokens;
        _apAgentOptions = apAgentOptions.Value;
        _authService = authService;
        _pilotProvisioning = pilotProvisioning;
        _catalogFactory = catalogFactory;
        _cache = cache;
        _logger = logger;
    }

    /// <summary>For the invoice-agent payload; respects <c>ApAgent:IncludePilotAuthInPayload</c>.</summary>
    public Task<ApAgentPilotAuth?> GetAuthForTenantAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default) =>
        IssueAsync(tenantId, requirePayloadFlag: true, cancellationToken);

    /// <summary>For the internal token endpoint; independent of the payload flag.</summary>
    public Task<ApAgentPilotAuth?> IssueForTenantAsync(
        Guid tenantId,
        CancellationToken cancellationToken = default) =>
        IssueAsync(tenantId, requirePayloadFlag: false, cancellationToken);

    private async Task<ApAgentPilotAuth?> IssueAsync(
        Guid tenantId,
        bool requirePayloadFlag,
        CancellationToken cancellationToken)
    {
        if (!_pilotOptions.Enabled || (requirePayloadFlag && !_apAgentOptions.IncludePilotAuthInPayload))
            return null;

        var pilotEmail = _pilotOptions.Email?.Trim();
        // Service-token mode needs no password: the API signs the token itself.
        if (string.IsNullOrWhiteSpace(pilotEmail)
            || (!_serviceAuth.UseServiceTokens && string.IsNullOrWhiteSpace(_pilotOptions.Password)))
            return null;

        var cacheKey = $"pilot-jwt:{tenantId:D}";
        if (_cache.TryGetValue(cacheKey, out ApAgentPilotAuth? cached)
            && cached != null
            && !IsExpiringSoon(cacheKey))
        {
            return cached;
        }

        await using var catalog = await _catalogFactory.CreateDbContextAsync(cancellationToken);
        var tenant = await catalog.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId && t.IsActive)
            .Select(t => new { t.ConnectionString })
            .FirstOrDefaultAsync(cancellationToken);

        if (tenant == null || string.IsNullOrWhiteSpace(tenant.ConnectionString))
        {
            _logger.LogWarning("Cannot issue pilot token: tenant {TenantId} not found or inactive.", tenantId);
            return null;
        }

        var ensured = await _pilotProvisioning.EnsurePilotUserAsync(
            tenantId,
            tenant.ConnectionString,
            cancellationToken: cancellationToken);
        if (ensured == null)
            return null;

        if (_serviceAuth.UseServiceTokens)
        {
            // No password login: mint a short-lived signed service token for this tenant.
            var minted = _serviceTokens.Issue(tenantId, ensured.UserId, pilotEmail);
            var serviceAuth = new ApAgentPilotAuth(ensured.UserId, pilotEmail, minted.AccessToken, minted.ExpiresInSeconds);
            var serviceExpiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, minted.ExpiresInSeconds - RefreshSkewSeconds));
            _cache.Set(cacheKey, serviceAuth, serviceExpiresAt);
            _cache.Set($"{cacheKey}:exp", serviceExpiresAt.UtcDateTime, serviceExpiresAt);
            return serviceAuth;
        }

        var login = await _authService.LoginAsync(
            pilotEmail,
            _pilotOptions.Password,
            tenantId,
            cancellationToken: cancellationToken);

        if (login is LoginRequiresTwoFactor)
        {
            throw new InvalidOperationException(
                $"Pilot user {pilotEmail} has 2FA enabled. Disable 2FA for the AP Agent service account.");
        }

        if (login is not LoginSuccess success)
        {
            _logger.LogWarning(
                "Pilot login failed for tenant {TenantId} ({Email}): {ResultType}",
                tenantId,
                pilotEmail,
                login.GetType().Name);
            return null;
        }

        var auth = new ApAgentPilotAuth(
            success.UserId,
            pilotEmail,
            success.AccessToken,
            success.ExpiresIn);

        var expiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, success.ExpiresIn - RefreshSkewSeconds));
        _cache.Set(cacheKey, auth, expiresAt);
        _cache.Set($"{cacheKey}:exp", expiresAt.UtcDateTime, expiresAt);

        if (ensured.Created)
        {
            _logger.LogInformation(
                "Created pilot user {Email} ({UserId}) for tenant {TenantId}.",
                pilotEmail,
                ensured.UserId,
                tenantId);
        }

        return auth;
    }

    private bool IsExpiringSoon(string cacheKey)
    {
        if (!_cache.TryGetValue($"{cacheKey}:exp", out DateTime expiresAtUtc))
            return true;

        return expiresAtUtc <= DateTime.UtcNow.AddSeconds(RefreshSkewSeconds);
    }
}
