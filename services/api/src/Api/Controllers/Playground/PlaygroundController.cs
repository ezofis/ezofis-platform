using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.OpenApi.Extensions;
using Microsoft.OpenApi.Models;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Swagger;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Security;
using Swashbuckle.AspNetCore.Swagger;

namespace SaaSApp.Api.Controllers.Playground;

/// <summary>
/// API Playground: create, list and revoke your API keys, see your usage, and list the endpoints a key can call.
/// A key works on every API endpoint through the <c>X-API-Key</c> header (see <c>PlaygroundApiKeyMiddleware</c>);
/// these endpoints only manage keys. Pages: <c>/playground/</c> (apps/web/public/playground).
/// </summary>
[ApiController]
[Route("api/playground")]
public sealed class PlaygroundController : ControllerBase
{
    private const string LoggedFrom = "PLAYGROUND";
    private const string EndpointsCacheKey = "playground-endpoints";

    /// <summary>Endpoint groups never shown in the playground (keys can't call them anyway).</summary>
    private static readonly string[] HiddenPathPrefixes = ["/api/auth", "/api/admin", "/api/Signup", "/api/playground", "/hangfire", "/swagger"];

    private readonly IPlaygroundApiKeyService _keys;
    private readonly IPlaygroundKeyGate _gate;
    private readonly IDbContextFactory<CatalogDbContext> _catalog;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly IConfiguration _configuration;
    private readonly IMemoryCache _cache;
    private readonly ILogger<PlaygroundController> _logger;

    public PlaygroundController(
        IPlaygroundApiKeyService keys,
        IPlaygroundKeyGate gate,
        IDbContextFactory<CatalogDbContext> catalog,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        ITenantConnectionStringResolver connectionResolver,
        IConfiguration configuration,
        IMemoryCache cache,
        ILogger<PlaygroundController> logger)
    {
        _keys = keys;
        _gate = gate;
        _catalog = catalog;
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _connectionResolver = connectionResolver;
        _configuration = configuration;
        _cache = cache;
        _logger = logger;
    }

    /// <summary>Playground settings for the sign-in page (social sign-in client ids, limits).</summary>
    [HttpGet("info")]
    [AllowAnonymous]
    public IActionResult GetInfo() => Ok(new
    {
        playgroundName = "API Playground",
        keyHeader = PlaygroundApiKeys.HeaderName,
        scopes = new[] { PlaygroundKeyScope.Read, PlaygroundKeyScope.ReadWrite },
        rateLimitPerMinute = int.TryParse(_configuration["Playground:RateLimitPerMinute"], out var perMinute)
            ? perMinute
            : PlaygroundRateLimiter.DefaultPerMinute,
        socialAuth = new
        {
            googleClientId = _configuration["Playground:GoogleClientId"] ?? "",
            msalClientId = _configuration["Playground:MsalClientId"] ?? ""
        }
    });

    /// <summary>
    /// Sign in (password, or Google/Microsoft with an id token) and create a new API key. The full key is in this
    /// response only; it is stored as a hash. Keys are read-only unless <c>scope</c> is <c>read-write</c>.
    /// </summary>
    [HttpPost("keys")]
    [AllowAnonymous]
    public async Task<IActionResult> CreateKey([FromBody] PlaygroundCreateKeyRequest request, CancellationToken cancellationToken)
    {
        var (signIn, denied) = await SignInAsync(request, cancellationToken);
        if (denied is not null)
            return denied;

        var expires = request.DaysValid > 0 ? DateTime.UtcNow.AddDays(Math.Min(request.DaysValid, 365)) : (DateTime?)null;
        var created = await _gate.InTenantAsync(signIn!.TenantId, (_, connection) =>
            _keys.CreateAsync(signIn.TenantId, connection,
                new CreatePlaygroundApiKeyRequest(signIn.Email, request.KeyLabel, expires, request.Scope), cancellationToken),
            cancellationToken);

        return Ok(new
        {
            apiKey = created.ApiKey,
            key = created.Key,
            tenantName = signIn.TenantName,
            message = "Copy this key now. It is not shown again."
        });
    }

    /// <summary>Your active keys in this organization (only a hint of each key is shown).</summary>
    [HttpGet("keys")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> ListKeys(CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        var keys = await _keys.ListAsync(caller!.TenantId, caller.ConnectionString, caller.Email, cancellationToken);
        return Ok(new { totalKeys = keys.Count, keys });
    }

    /// <summary>Turn off one of your keys. It stops working within a minute.</summary>
    [HttpDelete("keys/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> RevokeKey(Guid id, CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        var revoked = await _keys.RevokeAsync(caller!.TenantId, caller.ConnectionString, caller.Email, id, cancellationToken);
        return revoked
            ? Ok(new { message = "Key revoked. It stops working within a minute." })
            : NotFound(new { error = "Key not found." });
    }

    /// <summary>Your key usage in this organization: totals and the latest 500 calls.</summary>
    [HttpGet("usage")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> GetUsage(CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        return Ok(await _keys.GetUsageAsync(caller!.TenantId, caller.ConnectionString, caller.Email, cancellationToken));
    }

    /// <summary>
    /// The public part of the API's OpenAPI (v1) description: only endpoints marked <c>[PublicApi]</c>, with dropdown hints
    /// (<c>x-ezofis-lookup</c>). A new endpoint shows up here once it is marked public. Works while the Swagger page is off.
    /// </summary>
    [HttpGet("endpoints")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public IActionResult GetEndpoints([FromServices] ISwaggerProvider swagger)
    {
        var json = _cache.GetOrCreate(EndpointsCacheKey, entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(30);
            return FilteredOpenApiJson(swagger.GetSwagger("v1"));
        });
        return Content(json!, "application/json");
    }

    /// <summary>Keeps only the public (<c>[PublicApi]</c>) operations of <paramref name="document"/> and returns it as OpenAPI 3 JSON.</summary>
    public static string FilteredOpenApiJson(OpenApiDocument document)
    {
        foreach (var (path, item) in document.Paths.ToList())
        {
            // Only endpoints marked [PublicApi]; the hidden groups never, even if marked by mistake.
            foreach (var type in item.Operations.Keys.ToList())
            {
                if (IsHiddenPath(path) || !item.Operations[type].Extensions.ContainsKey(PublicApiOperationFilter.Extension))
                    item.Operations.Remove(type);
            }

            if (item.Operations.Count == 0)
                document.Paths.Remove(path);
        }

        document.Servers = [new OpenApiServer { Url = "/" }];
        return document.SerializeAsJson(Microsoft.OpenApi.OpenApiSpecVersion.OpenApi3_0);
    }

    public static bool IsHiddenPath(string path) =>
        HiddenPathPrefixes.Any(prefix =>
            path.Equals(prefix, StringComparison.OrdinalIgnoreCase)
            || path.StartsWith(prefix + "/", StringComparison.OrdinalIgnoreCase));

    private sealed record Caller(Guid TenantId, string ConnectionString, string Email);

    /// <summary>The signed-in user (or key owner): email from the token, organization from the token/header.</summary>
    private async Task<(Caller? Caller, IActionResult? Denied)> CallerAsync(CancellationToken cancellationToken)
    {
        var email = (User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? "").Trim();
        if (email.Length == 0)
            return (null, StatusCode(StatusCodes.Status403Forbidden, new { error = "The sign-in has no email." }));

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null || tenantId.Value == Guid.Empty)
            return (null, BadRequest(new { error = "X-Tenant-Id header is required." }));

        var connection = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connection))
            connection = await _connectionResolver.GetConnectionStringAsync(tenantId.Value, cancellationToken);
        if (string.IsNullOrWhiteSpace(connection))
        {
            _logger.LogWarning("Playground: tenant connection not resolved for {TenantId}", tenantId);
            return (null, BadRequest(new { error = "Organization database could not be resolved." }));
        }

        return (new Caller(tenantId.Value, connection, email), null);
    }

    private sealed record SignedIn(Guid TenantId, string? TenantName, string Email);

    private async Task<(SignedIn? SignedIn, IActionResult? Denied)> SignInAsync(PlaygroundCreateKeyRequest? request, CancellationToken cancellationToken)
    {
        var email = request?.UserName?.Trim();
        if (string.IsNullOrWhiteSpace(email) || email.Contains('\0'))
            return (null, BadRequest(new { error = "userName is required." }));

        var provider = NormalizeSocialProvider(request!.Provider);
        if (provider is null && string.IsNullOrWhiteSpace(request.Password))
            return (null, BadRequest(new { error = "password is required, or pass provider=google|microsoft with idToken." }));

        var (tenantId, tenantName, tenantError) = await ResolveTenantAsync(email, request.TenantId, cancellationToken);
        if (tenantError is not null)
            return (null, tenantError);

        LoginResult result;
        try
        {
            result = await _gate.InTenantAsync(tenantId, (sp, _) =>
            {
                var auth = sp.GetRequiredService<IEzofisAuthService>();
                return provider is null
                    ? auth.LoginAsync(email, request.Password!, tenantId, LoggedFrom,
                        HttpContext.Connection.RemoteIpAddress?.ToString(), Request.Headers.UserAgent.ToString(), cancellationToken)
                    : auth.SocialLoginAsync(email, provider, tenantId, new SocialProof(request.IdToken, null), cancellationToken, LoggedFrom);
            }, cancellationToken);
        }
        catch (UnauthorizedAccessException ex)
        {
            return (null, Unauthorized(new { error = ex.Message }));
        }
        catch (ArgumentException ex)
        {
            return (null, BadRequest(new { error = ex.Message }));
        }

        return result switch
        {
            LoginSuccess => (new SignedIn(tenantId, tenantName, email), null),
            LoginRequiresTwoFactor => (null, BadRequest(new { error = "This account uses two-factor sign-in, which the playground does not support yet." })),
            LoginRequiresPasswordSetup => (null, BadRequest(new { error = "Set your password in EZOFIS first, then try again." })),
            _ => (null, StatusCode(StatusCodes.Status500InternalServerError, new { error = "Unexpected sign-in result." }))
        };
    }

    /// <summary>Same lookup as the sign-in page (<c>GET /api/auth/tenants</c>): active organizations of this email.</summary>
    private async Task<(Guid TenantId, string? TenantName, IActionResult? Error)> ResolveTenantAsync(
        string email, Guid? requested, CancellationToken cancellationToken)
    {
        var normalized = email.ToLowerInvariant();
        await using var context = await _catalog.CreateDbContextAsync(cancellationToken);
        var tenants = await (
                from ut in context.UserTenants.AsNoTracking()
                join t in context.Tenants.AsNoTracking() on ut.TenantId equals t.Id
                where t.IsActive && ut.Email.ToLower() == normalized
                orderby t.Name
                select new { TenantId = t.Id, t.Name, ut.Role })
            .ToListAsync(cancellationToken);

        if (requested is { } id && id != Guid.Empty)
        {
            var match = tenants.FirstOrDefault(t => t.TenantId == id);
            return match is null
                ? (Guid.Empty, null, NotFound(new { error = "This email has no account in that organization." }))
                : (match.TenantId, match.Name, null);
        }

        return tenants.Count switch
        {
            0 => (Guid.Empty, null, NotFound(new { error = "No organization found for this email." })),
            1 => (tenants[0].TenantId, tenants[0].Name, null),
            _ => (Guid.Empty, null, Conflict(new
            {
                message = "Multiple organizations found for this email. Select one and try again.",
                requiresTenantSelection = true,
                tenants = tenants.Select(t => new { tenantId = t.TenantId, name = t.Name, role = t.Role })
            }))
        };
    }

    private static string? NormalizeSocialProvider(string? provider)
    {
        var value = provider?.Trim();
        if (string.IsNullOrEmpty(value)) return null;
        if (value.Equals("google", StringComparison.OrdinalIgnoreCase)) return "google";
        if (value.Equals("microsoft", StringComparison.OrdinalIgnoreCase) || value.Equals("office365", StringComparison.OrdinalIgnoreCase))
            return "microsoft";
        return null;
    }
}

/// <summary>Sign in and create a key. Sent as a JSON body so the password never appears in a URL or a log line.</summary>
/// <param name="DaysValid">0 = no expiry; at most 365.</param>
/// <param name="Scope"><c>read</c> (default) or <c>read-write</c>.</param>
public sealed record PlaygroundCreateKeyRequest(
    string? UserName,
    string? Password,
    string? Provider,
    string? IdToken,
    Guid? TenantId,
    int DaysValid,
    string? KeyLabel,
    string? Scope);
