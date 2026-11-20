using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Auth;

/// <summary>
/// Re-checks the signed-in user's password before a workflow action whose connection has
/// "Password" switched on. Changes nothing; a few wrong tries lock it for a while.
/// </summary>
[ApiController]
[Route("api/auth")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class ActionVerificationController : ControllerBase
{
    private const int MaxFailures = 5;
    private static readonly TimeSpan LockFor = TimeSpan.FromMinutes(5);

    private readonly IEzofisAuthService _authService;
    private readonly ITenantProvider _tenantProvider;
    private readonly IMemoryCache _cache;

    public ActionVerificationController(
        IEzofisAuthService authService,
        ITenantProvider tenantProvider,
        IMemoryCache cache)
    {
        _authService = authService;
        _tenantProvider = tenantProvider;
        _cache = cache;
    }

    /// <summary>
    /// <c>{ valid: true|false }</c>; <c>{ valid: true, passwordless: true }</c> when the user has no
    /// password (signs in with Microsoft/Google), so the action is not blocked. 429 after too many wrong tries.
    /// </summary>
    [HttpPost("verify-password")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> VerifyPassword(
        [FromBody] VerifyPasswordRequest request,
        CancellationToken cancellationToken)
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub");
        var tenantId = _tenantProvider.GetTenantId();
        if (!Guid.TryParse(sub, out var userId) || tenantId == null)
            return Unauthorized();

        var key = $"verify-password:{tenantId}:{userId}";
        var failures = _cache.TryGetValue(key, out int count) ? count : 0;
        if (failures >= MaxFailures)
            return StatusCode(StatusCodes.Status429TooManyRequests,
                new { error = "Too many wrong passwords. Try again in a few minutes." });

        var result = await _authService.VerifyOwnPasswordAsync(
            userId, tenantId.Value, request.Password ?? string.Empty, cancellationToken);
        if (result == null)
            return Ok(new { valid = true, passwordless = true });
        if (result == true)
        {
            _cache.Remove(key);
            return Ok(new { valid = true });
        }

        _cache.Set(key, failures + 1, LockFor);
        return Ok(new { valid = false });
    }
}

public sealed record VerifyPasswordRequest(string? Password);
