using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.OpenApi.Extensions;
using Microsoft.OpenApi.Models;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Swagger;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;
using SaaSApp.Security;
using Swashbuckle.AspNetCore.Swagger;

namespace SaaSApp.Api.Controllers.Playground;

/// <summary>
/// API Playground: manage your API keys (create, list, rotate, revoke), see your usage, and list the public endpoints
/// a key can call. Keys are managed with your normal EZOFIS sign-in (the playground pages reuse the app's session);
/// a key itself is used with the <c>X-API-Key</c> header on public endpoints (see <c>PlaygroundApiKeyMiddleware</c>).
/// Pages: <c>/playground/</c> (apps/web/public/playground).
/// </summary>
[ApiController]
[Route("api/playground")]
public sealed class PlaygroundController : ControllerBase
{
    private const string EndpointsCacheKey = "playground-endpoints";
    internal const string TrialEndedMessage = "Your trial has ended. Keys can still read data, but new keys and changes need a plan.";
    private const string PublicDocumentCacheKey = "playground-public-openapi";

    /// <summary>Longest key name accepted (the database column is wider).</summary>
    public const int MaxKeyNameLength = 100;

    /// <summary>Endpoint groups never shown in the playground (keys can't call them anyway).</summary>
    private static readonly string[] HiddenPathPrefixes = ["/api/auth", "/api/admin", "/api/Signup", "/api/playground", "/hangfire", "/swagger"];

    private readonly IPlaygroundApiKeyService _keys;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly IConfiguration _configuration;
    private readonly IMemoryCache _cache;
    private readonly ILogger<PlaygroundController> _logger;

    public PlaygroundController(
        IPlaygroundApiKeyService keys,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        ITenantConnectionStringResolver connectionResolver,
        IConfiguration configuration,
        IMemoryCache cache,
        ILogger<PlaygroundController> logger)
    {
        _keys = keys;
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _connectionResolver = connectionResolver;
        _configuration = configuration;
        _cache = cache;
        _logger = logger;
    }

    /// <summary>Playground settings for the pages (key header, scopes, rate limit).</summary>
    [HttpGet("info")]
    [AllowAnonymous]
    public IActionResult GetInfo() => Ok(new
    {
        playgroundName = "API Playground",
        keyHeader = PlaygroundApiKeys.HeaderName,
        scopes = new[] { PlaygroundKeyScope.Read, PlaygroundKeyScope.ReadWrite },
        // MCP keys (ezm_…) for coding assistants; they need an expiry of 1 to mcpMaxDaysValid days.
        mcpScopes = new[] { PlaygroundKeyScope.Mcp, PlaygroundKeyScope.McpRead },
        mcpMaxDaysValid = _configuration.GetValue<int?>("Mcp:KeyMaxDays") ?? 90,
        maxDaysValid = 365,
        // The EZOFIS MCP server for this site (e.g. https://mcp-nonprod.ezofis.com/mcp on dev) and whether AI tools can
        // sign in with EZOFIS (OAuth). Null address: not set for this site; the pages fall back by host name.
        mcpServerUrl = McpServerUrl(),
        mcpSignIn = HttpContext.RequestServices.GetService<Microsoft.Extensions.Options.IOptions<SaaSApp.Api.Services.OAuth.OAuthOptions>>()?.Value.Configured == true,
        rateLimitPerMinute = int.TryParse(_configuration["Playground:RateLimitPerMinute"], out var perMinute)
            ? perMinute
            : PlaygroundRateLimiter.DefaultPerMinute
    });

    /// <summary>
    /// Create a new API key for yourself in the organization you are signed in to. Needs your normal EZOFIS sign-in
    /// (an API key can't create keys). The full key is in this response only; it is stored as a hash. Keys are
    /// read-only unless <c>scope</c> is <c>read-write</c>. With scope <c>mcp</c> or <c>mcp-read</c> the key is an MCP key
    /// (<c>ezm_…</c>) for coding assistants: it needs an expiry (1 to 90 days), MCP switched on for the organization and the
    /// "Use MCP" permission.
    /// </summary>
    [HttpPost("keys")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> CreateKey([FromBody] PlaygroundCreateKeyRequest? request, CancellationToken cancellationToken)
    {
        var invalid = Validate(request);
        if (invalid is not null)
            return invalid;

        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;
        if (await LiveNeedsPlanAsync(caller!.TenantId, cancellationToken) is { } needsPlan)
            return needsPlan;

        if (PlaygroundKeyScope.IsMcp(request!.Scope)
            && await Mcp().CheckKeyCreationAsync(caller!.TenantId, caller.ConnectionString, caller.Email, request.Scope!, request.DaysValid, cancellationToken)
                is { } problem)
            return StatusCode(problem.Status, new { error = problem.Error, message = problem.Message });

        var expires = request!.DaysValid > 0 ? DateTime.UtcNow.AddDays(request.DaysValid) : (DateTime?)null;
        var created = await _keys.CreateAsync(caller!.TenantId, caller.ConnectionString,
            new CreatePlaygroundApiKeyRequest(caller.Email, request.Name!.Trim(), expires, request.Scope), cancellationToken);

        return Ok(new { apiKey = created.ApiKey, key = created.Key, message = "Copy this key now. It is not shown again." });
    }

    /// <summary>
    /// Whether AI tools can connect to this organization (Sandbox or Live) through MCP: MCP is on in EZOFIS, the
    /// organization's admin switched it on (Settings › MCP), and the caller's role has "Use MCP". Only then does the
    /// playground show the MCP server address.
    /// </summary>
    [HttpGet("mcp")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> McpStatus(CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        var mcp = Mcp();
        var plan = await Plans().GetAsync(caller!.TenantId, cancellationToken);
        var platform = mcp.PlatformEnabled;
        var org = false;
        var allowed = false;
        var readOnly = false;
        if (platform)
        {
            await McpStore.EnsureSchemaAsync(caller.TenantId, caller.ConnectionString, cancellationToken);
            var settings = await McpStore.GetSettingsAsync(caller.ConnectionString, cancellationToken);
            org = settings.Enabled;
            readOnly = settings.ReadOnlyKeys;
            allowed = org && await McpStore.HasPermissionAsync(caller.ConnectionString, caller.Email, cancellationToken);
        }

        var oauth = HttpContext.RequestServices.GetService<Microsoft.Extensions.Options.IOptions<SaaSApp.Api.Services.OAuth.OAuthOptions>>()?.Value;
        // "ready": the AI tool can connect now. The server address is given only then.
        var ready = platform && org && allowed && plan.KeysAllowed;
        return Ok(new
        {
            environment = plan.Environment,
            platformEnabled = platform,
            organizationEnabled = org,
            canUse = allowed,
            readOnlyKeys = readOnly,
            keysAllowed = plan.KeysAllowed,
            ready,
            serverUrl = ready ? McpServerUrl() : null,
            signIn = ready && oauth?.Configured == true
        });
    }

    /// <summary>Your active keys in this organization (only a hint of each key is shown), with when each was last used.</summary>
    [HttpGet("keys")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> ListKeys(CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        var keys = await _keys.ListAsync(caller!.TenantId, caller.ConnectionString, caller.Email, cancellationToken);
        var plan = await Plans().GetAsync(caller.TenantId, cancellationToken);
        // Trial over without a plan: the App and its Sandbox are view only (SandboxLockMiddleware). Keys still read, but
        // no key can be made or rotated, so the page says so instead of offering Create key.
        var lockService = HttpContext?.RequestServices.GetService<SaaSApp.Api.Services.Sandbox.SandboxService>();
        var trialEnded = lockService is not null && await lockService.IsLockedAsync(caller.TenantId, cancellationToken);
        // environment / keysAllowed: Sandbox keys always work; Live keys only once the App is paid.
        return Ok(new
        {
            totalKeys = keys.Count,
            keys,
            environment = plan.Environment,
            subscriptionStatus = plan.SubscriptionStatus,
            trialEnded,
            keysAllowed = plan.KeysAllowed && !trialEnded,
            keysBlocked = trialEnded ? TrialEndedMessage : plan.Blocked
        });
    }

    /// <summary>
    /// Replace one of your keys: a new key with the same name, access and expiry date is created (shown once), and the
    /// old key is revoked. Needs your normal EZOFIS sign-in.
    /// </summary>
    [HttpPost("keys/{id:guid}/rotate")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> RotateKey(Guid id, CancellationToken cancellationToken)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        if (await LiveNeedsPlanAsync(caller!.TenantId, cancellationToken) is { } needsPlan)
            return needsPlan;

        var keys = await _keys.ListAsync(caller!.TenantId, caller.ConnectionString, caller.Email, cancellationToken);
        var old = keys.FirstOrDefault(k => k.Id == id);
        if (old is null)
            return NotFound(new { error = "Key not found." });
        if (old.IsExpired)
            return BadRequest(new { error = "This key has expired. Create a new key instead." });
        // An MCP key is only replaced while its owner may still make MCP keys (the expiry stays the same).
        if (PlaygroundKeyScope.IsMcp(old.Scope)
            && await Mcp().CheckKeyCreationAsync(caller.TenantId, caller.ConnectionString, caller.Email, old.Scope, null, cancellationToken)
                is { } problem)
            return StatusCode(problem.Status, new { error = problem.Error, message = problem.Message });

        // New key first, so a failure never leaves the caller with no working key.
        var created = await _keys.CreateAsync(caller.TenantId, caller.ConnectionString,
            new CreatePlaygroundApiKeyRequest(caller.Email, old.KeyLabel, old.ExpiresAtUtc, old.Scope), cancellationToken);
        await _keys.RevokeAsync(caller.TenantId, caller.ConnectionString, caller.Email, old.Id, cancellationToken);

        return Ok(new
        {
            apiKey = created.ApiKey,
            key = created.Key,
            revokedKeyId = old.Id,
            message = "Copy the new key now. It is not shown again. The old key stops working within a minute."
        });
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

    /// <summary>Your key usage in this organization over the last <paramref name="days"/> days (1-90, default 7): totals, calls per day and the latest 500 calls.</summary>
    [HttpGet("usage")]
    [Authorize(Policy = AuthorizationPolicies.TenantUser)]
    public async Task<IActionResult> GetUsage([FromQuery] int days = PlaygroundApiUsage.DefaultDays, CancellationToken cancellationToken = default)
    {
        var (caller, denied) = await CallerAsync(cancellationToken);
        if (denied is not null)
            return denied;

        return Ok(await _keys.GetUsageAsync(caller!.TenantId, caller.ConnectionString, caller.Email, days, cancellationToken));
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

    /// <summary>
    /// The public API description (OpenAPI 3) for anyone: AI coding tools, Postman, code generators. Only public
    /// endpoints, with no sign-in, tenant or internal details (see <see cref="PublicApiDocument"/>). No sign-in needed.
    /// </summary>
    [HttpGet("openapi.json")]
    [AllowAnonymous]
    public IActionResult GetPublicOpenApi([FromServices] ISwaggerProvider swagger)
    {
        Response.Headers.CacheControl = "public, max-age=300";
        return Content(PublicApiDocument.WithServer(PublicJson(swagger), SiteUrl()), "application/json");
    }

    /// <summary>A short plain-text guide to the public API for AI assistants (llms.txt). No sign-in needed.</summary>
    [HttpGet("llms.txt")]
    [AllowAnonymous]
    public IActionResult GetLlmsTxt([FromServices] ISwaggerProvider swagger)
    {
        Response.Headers.CacheControl = "public, max-age=300";
        var perMinute = int.TryParse(_configuration["Playground:RateLimitPerMinute"], out var n) ? n : PlaygroundRateLimiter.DefaultPerMinute;
        return Content(PublicApiDocument.BuildLlmsTxt(PublicJson(swagger), SiteUrl(), perMinute), "text/plain; charset=utf-8");
    }

    /// <summary>The stripped public document, cached without a site address (that is added per request, never cached).</summary>
    private string PublicJson(ISwaggerProvider swagger) =>
        _cache.GetOrCreate(PublicDocumentCacheKey, entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(30);
            return PublicApiDocument.Strip(FilteredOpenApiJson(swagger.GetSwagger("v1")));
        })!;

    /// <summary>The MCP server address: the OAuth resource when set (<c>Mcp:OAuth:Resource</c>), else <c>Mcp:PublicUrl</c>.</summary>
    private string? McpServerUrl()
    {
        var oauth = HttpContext.RequestServices.GetService<Microsoft.Extensions.Options.IOptions<SaaSApp.Api.Services.OAuth.OAuthOptions>>()?.Value;
        var url = oauth?.ResourceUri ?? _configuration["Mcp:PublicUrl"]?.Trim().TrimEnd('/');
        // https only, except a local MCP server on this machine (development).
        return Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == Uri.UriSchemeHttps || (u.Scheme == Uri.UriSchemeHttp && u.IsLoopback)) ? url : null;
    }

    /// <summary>The site the caller used, e.g. https://dev.ezofis.com (nginx and Azure pass the scheme in X-Forwarded-Proto).</summary>
    private string SiteUrl()
    {
        var forwarded = Request.Headers["X-Forwarded-Proto"].ToString().Split(',')[0].Trim();
        var scheme = forwarded is "http" or "https" ? forwarded : Request.Scheme;
        return scheme + "://" + Request.Host.Value;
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
                {
                    item.Operations.Remove(type);
                    continue;
                }

                // Catalogue routes: its reviewed name and description read better than the code's comments.
                if (PublicApiRoutes.Find(type.ToString(), path) is { } route)
                {
                    var operation = item.Operations[type];
                    if (!string.IsNullOrWhiteSpace(route.Title))
                        operation.Summary = route.Title;
                    if (!string.IsNullOrWhiteSpace(route.Description))
                        operation.Description = route.Description;
                }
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

    /// <summary>A name is required (so keys can be told apart); expiry is at most 365 days.</summary>
    private BadRequestObjectResult? Validate(PlaygroundCreateKeyRequest? request)
    {
        var name = request?.Name?.Trim();
        if (string.IsNullOrEmpty(name))
            return BadRequest(new { error = "name is required." });
        if (name.Length > MaxKeyNameLength || name.Contains('\0'))
            return BadRequest(new { error = $"name must be at most {MaxKeyNameLength} characters." });
        if (request!.DaysValid is < 0 or > 365)
            return BadRequest(new { error = "daysValid must be between 0 (no expiry) and 365." });
        return null;
    }

    private IPlaygroundPlanGate Plans() => HttpContext.RequestServices.GetRequiredService<IPlaygroundPlanGate>();

    /// <summary>403 <c>live_needs_plan</c> when this is a Live App that is not paid; null when keys may be made.</summary>
    private async Task<IActionResult?> LiveNeedsPlanAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        var plan = await Plans().GetAsync(tenantId, cancellationToken);
        return plan.KeysAllowed
            ? null
            : StatusCode(StatusCodes.Status403Forbidden, new { error = plan.Blocked, code = PlaygroundKeyPlan.BlockedCode, message = plan.Blocked });
    }

    /// <summary>MCP key checks; only resolved when an MCP key is made or rotated.</summary>
    private McpSettingsService Mcp() => HttpContext.RequestServices.GetRequiredService<McpSettingsService>();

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
}

/// <summary>Create a key for the signed-in user.</summary>
/// <param name="Name">Required, at most 100 characters, e.g. "Invoice import script".</param>
/// <param name="DaysValid">0 = no expiry; at most 365.</param>
/// <param name="Scope"><c>read</c> (default) or <c>read-write</c>.</param>
public sealed record PlaygroundCreateKeyRequest(string? Name, int DaysValid, string? Scope);
