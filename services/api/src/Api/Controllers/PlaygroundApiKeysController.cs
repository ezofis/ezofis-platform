using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Playground API key and usage storage in the tenant database.
/// Signed-in tenant users only, and every call is limited to the caller's own email:
/// a user can create, list, look up and log usage for their own keys and no one else's.
/// These endpoints used to be anonymous and returned the stored (base64) password.
/// </summary>
[ApiController]
[Route("api/playground")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class PlaygroundApiKeysController : ControllerBase
{
    private readonly IPlaygroundApiKeyService _service;
    private readonly ITenantProvider _tenantProvider;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ITenantConnectionStringResolver _connectionResolver;
    private readonly ILogger<PlaygroundApiKeysController> _logger;

    public PlaygroundApiKeysController(
        IPlaygroundApiKeyService service,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        ITenantConnectionStringResolver connectionResolver,
        ILogger<PlaygroundApiKeysController> logger)
    {
        _service = service;
        _tenantProvider = tenantProvider;
        _connectionProvider = connectionProvider;
        _connectionResolver = connectionResolver;
        _logger = logger;
    }

    /// <summary>Create and store a playground API key for the signed-in user.</summary>
    [HttpPost("api-keys")]
    public async Task<IActionResult> CreateApiKey(
        [FromBody] CreatePlaygroundApiKeyRequest request,
        CancellationToken cancellationToken)
    {
        var (email, denied) = CallerEmailFor(request.Email);
        if (denied is not null)
            return denied;
        if (string.IsNullOrWhiteSpace(request.ApiKey))
            return BadRequest(new { error = "apiKey is required." });

        var tenant = await ResolveTenantAsync(cancellationToken);
        if (tenant.Error is not null)
            return tenant.Error;

        var created = await _service.CreateAsync(
            tenant.TenantId!.Value, tenant.ConnectionString!, request with { Email = email }, cancellationToken);
        return Ok(created);
    }

    /// <summary>List the signed-in user's playground API keys in the current tenant.</summary>
    [HttpGet("api-keys")]
    public async Task<IActionResult> ListApiKeys(
        [FromQuery] string? email,
        CancellationToken cancellationToken)
    {
        var (callerEmail, denied) = CallerEmailFor(email);
        if (denied is not null)
            return denied;

        var tenant = await ResolveTenantAsync(cancellationToken);
        if (tenant.Error is not null)
            return tenant.Error;

        var keys = await _service.ListAsync(tenant.TenantId!.Value, tenant.ConnectionString!, callerEmail, cancellationToken);
        return Ok(new { totalKeys = keys.Count, keys });
    }

    /// <summary>Resolve tenant from one of the signed-in user's API keys (catalog route table).</summary>
    [HttpGet("api-keys/lookup")]
    public async Task<IActionResult> LookupApiKey(
        [FromQuery] string apiKey,
        CancellationToken cancellationToken)
    {
        var (callerEmail, denied) = CallerEmailFor(null);
        if (denied is not null)
            return denied;
        if (string.IsNullOrWhiteSpace(apiKey))
            return BadRequest(new { error = "apiKey is required." });

        var lookup = await _service.LookupByApiKeyAsync(apiKey, cancellationToken);
        if (lookup is null || !SameEmail(lookup.Email, callerEmail))
            return NotFound(new { error = "API key not found." });

        return Ok(lookup);
    }

    /// <summary>Get one of the signed-in user's keys from the tenant DB after lookup.</summary>
    [HttpGet("api-keys/by-key")]
    public async Task<IActionResult> GetApiKeyByValue(
        [FromQuery] string apiKey,
        CancellationToken cancellationToken)
    {
        var (callerEmail, denied) = CallerEmailFor(null);
        if (denied is not null)
            return denied;
        if (string.IsNullOrWhiteSpace(apiKey))
            return BadRequest(new { error = "apiKey is required." });

        var lookup = await _service.LookupByApiKeyAsync(apiKey, cancellationToken);
        if (lookup is null || !SameEmail(lookup.Email, callerEmail))
            return NotFound(new { error = "API key not found." });

        var conn = await _connectionResolver.GetConnectionStringAsync(lookup.TenantId, cancellationToken);
        if (string.IsNullOrWhiteSpace(conn))
            return StatusCode(500, new { error = "Tenant connection not found." });

        var record = await _service.GetByApiKeyAsync(lookup.TenantId, conn, apiKey, cancellationToken);
        if (record is null || !SameEmail(record.Email, callerEmail))
            return NotFound(new { error = "API key not found in tenant database." });

        if (record.IsExpired)
            return Unauthorized(new { message = "API Key has expired." });

        return Ok(record);
    }

    /// <summary>Insert a playground API usage log row for the signed-in user.</summary>
    [HttpPost("api-usage")]
    public async Task<IActionResult> RecordUsage(
        [FromBody] RecordPlaygroundApiUsageRequest request,
        CancellationToken cancellationToken)
    {
        var (callerEmail, denied) = CallerEmailFor(request.Email);
        if (denied is not null)
            return denied;

        var tenant = await ResolveTenantAsync(cancellationToken);
        if (tenant.Error is not null)
            return tenant.Error;

        await _service.RecordUsageAsync(
            tenant.TenantId!.Value, tenant.ConnectionString!, request with { Email = callerEmail }, cancellationToken);
        return Ok(new { message = "Usage recorded." });
    }

    /// <summary>Get the signed-in user's usage summary in the current tenant.</summary>
    [HttpGet("api-usage")]
    public async Task<IActionResult> GetUsage(
        [FromQuery] string? email,
        CancellationToken cancellationToken)
    {
        var (callerEmail, denied) = CallerEmailFor(email);
        if (denied is not null)
            return denied;

        var tenant = await ResolveTenantAsync(cancellationToken);
        if (tenant.Error is not null)
            return tenant.Error;

        var summary = await _service.GetUsageAsync(tenant.TenantId!.Value, tenant.ConnectionString!, callerEmail, cancellationToken);
        return Ok(summary);
    }

    /// <summary>
    /// The signed-in user's email. A requested email (query or body) must be the same address,
    /// otherwise the call is refused with 403. No email claim on the token is also 403.
    /// </summary>
    private (string Email, IActionResult? Denied) CallerEmailFor(string? requestedEmail)
    {
        var callerEmail = (User.FindFirstValue("email")
            ?? User.FindFirstValue(ClaimTypes.Email)
            ?? "").Trim();

        if (callerEmail.Length == 0)
            return ("", StatusCode(StatusCodes.Status403Forbidden, new { error = "The sign-in has no email." }));

        if (!string.IsNullOrWhiteSpace(requestedEmail) && !SameEmail(requestedEmail, callerEmail))
            return ("", StatusCode(StatusCodes.Status403Forbidden, new { error = "You can only use your own playground keys." }));

        return (callerEmail, null);
    }

    private static bool SameEmail(string? a, string? b) =>
        string.Equals(a?.Trim(), b?.Trim(), StringComparison.OrdinalIgnoreCase);

    private async Task<(Guid? TenantId, string? ConnectionString, IActionResult? Error)> ResolveTenantAsync(
        CancellationToken cancellationToken)
    {
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId is null || tenantId.Value == Guid.Empty)
            return (null, null, BadRequest(new { error = "X-Tenant-Id header is required." }));

        var connectionString = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            connectionString = await _connectionResolver.GetConnectionStringAsync(tenantId.Value, cancellationToken);
            if (!string.IsNullOrWhiteSpace(connectionString))
                _connectionProvider.SetConnectionString(connectionString);
        }

        if (string.IsNullOrWhiteSpace(connectionString))
        {
            _logger.LogWarning("Tenant connection not resolved for playground request. TenantId={TenantId}", tenantId);
            return (null, null, BadRequest(new { error = "Tenant database connection could not be resolved." }));
        }

        return (tenantId, connectionString, null);
    }
}
