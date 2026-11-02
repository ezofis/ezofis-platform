using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Lets the AI service obtain a short-lived service token for work it starts itself (mail, FTP, progress reports).
/// Not for browsers: the web container's nginx returns 404 for <c>/api/internal/</c>, and the call needs the
/// per-environment key in <c>X-Service-Key</c>. Fails closed when no key is configured.
/// </summary>
[ApiController]
[AllowAnonymous]
[Route("api/internal/service-token")]
public sealed class InternalServiceTokenController : ControllerBase
{
    public const string KeyHeader = "X-Service-Key";

    private readonly ServiceAuthOptions _options;
    private readonly IServiceAuthTokenProvider _tokens;
    private readonly ILogger<InternalServiceTokenController> _logger;

    public InternalServiceTokenController(
        IOptions<ServiceAuthOptions> options,
        IServiceAuthTokenProvider tokens,
        ILogger<InternalServiceTokenController> logger)
    {
        _options = options.Value;
        _tokens = tokens;
        _logger = logger;
    }

    public sealed record ServiceTokenRequest(Guid TenantId);

    public sealed record ServiceTokenResponse(string AccessToken, string TokenType, int ExpiresInSeconds);

    [HttpPost]
    public async Task<IActionResult> Issue([FromBody] ServiceTokenRequest request, CancellationToken cancellationToken)
    {
        // Switched off unless a key is configured and service tokens are in use.
        if (string.IsNullOrWhiteSpace(_options.InternalKey) || !_options.UseServiceTokens)
            return NotFound();

        if (!KeyMatches(Request.Headers[KeyHeader].ToString(), _options.InternalKey))
        {
            _logger.LogWarning("Rejected a service-token request: missing or wrong {Header}.", KeyHeader);
            return Unauthorized(new { error = "Invalid service key." });
        }

        if (request is null || request.TenantId == Guid.Empty)
            return BadRequest(new { error = "tenantId is required." });

        Workflow.Application.Contracts.ApAgentPilotAuth? auth;
        try
        {
            auth = await _tokens.IssueForTenantAsync(request.TenantId, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Log the cause; tell the caller nothing about it.
            _logger.LogError(ex, "Service token issuance failed for tenant {TenantId}.", request.TenantId);
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                new { error = "Service token unavailable for this tenant." });
        }

        if (auth is null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                new { error = "Service token unavailable for this tenant." });

        return Ok(new ServiceTokenResponse(auth.AccessToken, "Bearer", auth.ExpiresInSeconds));
    }

    /// <summary>Constant-time comparison so response timing reveals nothing about the key.</summary>
    public static bool KeyMatches(string? presented, string expected)
    {
        if (string.IsNullOrEmpty(presented))
            return false;
        var a = SHA256.HashData(Encoding.UTF8.GetBytes(presented));
        var b = SHA256.HashData(Encoding.UTF8.GetBytes(expected));
        return CryptographicOperations.FixedTimeEquals(a, b);
    }
}
