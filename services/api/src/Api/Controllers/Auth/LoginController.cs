using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Controllers.Auth;

/// <summary>Ezofis email/password login. Send X-Tenant-Id header to select organization.</summary>
[ApiController]
[Route("api/auth")]
[AllowAnonymous]
public sealed class LoginController : ControllerBase
{
    private readonly IEzofisAuthService _authService;
    private readonly ITenantProvider _tenantProvider;
    private readonly ILogger<LoginController> _logger;
    private readonly RefreshTokenOptions _refreshOptions;

    public LoginController(
        IEzofisAuthService authService,
        ITenantProvider tenantProvider,
        ILogger<LoginController> logger,
        IOptions<RefreshTokenOptions> refreshOptions)
    {
        _refreshOptions = refreshOptions.Value;
        _authService = authService;
        _tenantProvider = tenantProvider;
        _logger = logger;
    }

    /// <summary>Login with email and password. If 2FA enabled, returns tempToken (and sends email OTP when MFA method is Email OTP); call POST /2fa/complete with code.</summary>
    [HttpPost("ezofis/login")]
    [SaaSApp.Api.Services.AuditLog.AuditSignIn]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(LoginRequiresTwoFactor), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(LoginRequiresPasswordSetup), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Login([FromBody] LoginRequest request, CancellationToken cancellationToken)
    {
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "X-Tenant-Id header is required to select organization." });

        try
        {
            var result = await _authService.LoginAsync(
                request.Email,
                request.Password,
                tenantId.Value,
                request.LoggedFrom,
                HttpContext.Connection.RemoteIpAddress?.ToString(),
                Request.Headers.UserAgent.ToString(),
                cancellationToken,
                request.ShareToken,
                request.SignInviteToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogError(ex, "Login failed due to configuration or user profile data.");
            return StatusCode(StatusCodes.Status500InternalServerError, BuildLoginConfigError(ex));
        }
    }

    /// <summary>Complete login after 2FA. Use tempToken from login response and code from email OTP or authenticator app.</summary>
    [HttpPost("2fa/complete")]
    [SaaSApp.Api.Services.AuditLog.AuditSignIn]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> CompleteTwoFactor([FromBody] CompleteTwoFactorRequest request, CancellationToken cancellationToken)
    {
        try
        {
            var result = await _authService.CompleteTwoFactorAsync(request.TempToken, request.Code, cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogError(ex, "2FA completion failed due to configuration or user profile data.");
            return StatusCode(StatusCodes.Status500InternalServerError, BuildLoginConfigError(ex));
        }
    }

    /// <summary>
    /// Social login (Google / Microsoft). Email + provider only — no password.
    /// User must exist with matching loginType/authStrategy (GOOGLE or MICROSOFT).
    /// If 2FA is on, returns tempToken (and emails the code for email 2FA); call POST /2fa/complete with the code.
    /// </summary>
    [HttpPost("social/login")]
    [SaaSApp.Api.Services.AuditLog.AuditSignIn]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(LoginRequiresTwoFactor), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> SocialLogin([FromBody] SocialLoginRequest request, CancellationToken cancellationToken)
    {
        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "X-Tenant-Id header is required to select organization." });

        try
        {
            var result = await _authService.SocialLoginAsync(request.Email, request.Provider, tenantId.Value, new SocialProof(request.IdToken, request.AccessToken), cancellationToken, request.LoggedFrom);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            _logger.LogError(ex, "Social login failed due to configuration or user profile data.");
            return StatusCode(StatusCodes.Status500InternalServerError, BuildLoginConfigError(ex));
        }
    }

    /// <summary>
    /// Set first-time password for a workflow inbox / guest file share invite (EZOFIS users only).
    /// No X-Tenant-Id required — tenant is resolved from the share token.
    /// Returns JWT on success; use shareToken on repository file APIs after login.
    /// </summary>
    [HttpPost("share/set-password")]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> SetShareInvitePassword(
        [FromBody] SetShareInvitePasswordRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await _authService.SetShareInvitePasswordAsync(
                request.ShareToken,
                request.Email,
                request.Password,
                cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Social login (Google / Microsoft) for a workflow inbox / guest file share invite.
    /// Call after client-side Google/Microsoft OAuth. No X-Tenant-Id — tenant from share token.
    /// </summary>
    [HttpPost("share/social-login")]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> SetShareInviteSocialLogin(
        [FromBody] SetShareInviteSocialLoginRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await _authService.SetShareInviteSocialLoginAsync(
                request.ShareToken,
                request.Email,
                request.Provider,
                new SocialProof(request.IdToken, request.AccessToken),
                cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Set first-time password for a repository sign-request invite. No X-Tenant-Id — tenant from invite token.</summary>
    [HttpPost("sign-request/set-password")]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    public async Task<IActionResult> SetSignInvitePassword(
        [FromBody] SetSignInvitePasswordRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await _authService.SetSignInvitePasswordAsync(
                request.InviteToken, request.Email, request.Password, cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Social login for a repository sign-request invite. No X-Tenant-Id — tenant from invite token.</summary>
    [HttpPost("sign-request/social-login")]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    public async Task<IActionResult> SetSignInviteSocialLogin(
        [FromBody] SetSignInviteSocialLoginRequest request,
        CancellationToken cancellationToken)
    {
        try
        {
            var result = await _authService.SetSignInviteSocialLoginAsync(
                request.InviteToken, request.Email, request.Provider, new SocialProof(request.IdToken, request.AccessToken), cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Mobile app: swap a refresh token for a new access token and a new refresh token (the old one stops working).
    /// Requires X-Tenant-Id. 404 while refresh tokens are off (EzofisAuth:RefreshTokens:Enabled).
    /// Call it once at a time per device: a token presented twice after the grace period ends the sign-in.
    /// </summary>
    [HttpPost("refresh")]
    [ProducesResponseType(typeof(LoginSuccess), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Refresh([FromBody] RefreshTokenRequest request, CancellationToken cancellationToken)
    {
        if (!_refreshOptions.Enabled)
            return NotFound();

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "X-Tenant-Id header is required to select organization." });

        try
        {
            var result = await _authService.RefreshAsync(
                request?.RefreshToken ?? string.Empty,
                tenantId.Value,
                HttpContext.Connection.RemoteIpAddress?.ToString(),
                Request.Headers.UserAgent.ToString(),
                cancellationToken);
            return Ok(result);
        }
        catch (UnauthorizedAccessException ex)
        {
            return Unauthorized(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Mobile app sign-out: ends the sign-in a refresh token belongs to. Always 204 (unknown tokens are ignored). Requires X-Tenant-Id.</summary>
    [HttpPost("refresh/revoke")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> RevokeRefresh([FromBody] RefreshTokenRequest request, CancellationToken cancellationToken)
    {
        if (!_refreshOptions.Enabled)
            return NotFound();

        var tenantId = _tenantProvider.GetTenantId();
        if (tenantId == null)
            return BadRequest(new { error = "X-Tenant-Id header is required to select organization." });

        await _authService.RevokeRefreshTokenAsync(request?.RefreshToken ?? string.Empty, tenantId.Value, cancellationToken);
        return NoContent();
    }

    private object BuildLoginConfigError(InvalidOperationException ex) => new { error = ex.Message };
}

/// <summary>Refresh token from a mobile sign-in (or the last refresh). Requires X-Tenant-Id header.</summary>
public record RefreshTokenRequest(string? RefreshToken);

/// <summary>Email and password for Ezofis login. Requires X-Tenant-Id header.</summary>
/// <param name="LoggedFrom">Client-supplied login channel, e.g. "WEB" or "MOBILE". Recorded against the login history row; defaults to WEB if omitted.</param>
/// <param name="ShareToken">Token of a share link sent to this email. An external user (share or sign-request guest) can sign in here only with it (or with SignInviteToken).</param>
/// <param name="SignInviteToken">Token of a sign-request invite sent to this email, used the same way.</param>
public record LoginRequest(string Email, string Password, string? LoggedFrom = null, string? ShareToken = null, string? SignInviteToken = null);

/// <summary>TempToken from login response when 2FA required; Code from email OTP or authenticator app. Requires X-Tenant-Id header.</summary>
public record CompleteTwoFactorRequest(string TempToken, string Code);

/// <summary>Social login: email + provider (google or microsoft) + the provider's idToken or accessToken that proves the email. Requires X-Tenant-Id header. No password.</summary>
/// <param name="LoggedFrom">Client channel, e.g. "MOBILE": mobile sign-ins get a refresh token when refresh tokens are on.</param>
public record SocialLoginRequest(string Email, string Provider, string? IdToken = null, string? AccessToken = null, string? LoggedFrom = null);

/// <summary>First-time password for guest share invite from workflow inbox (EZOFIS only).</summary>
public record SetShareInvitePasswordRequest(string ShareToken, string Email, string Password);

/// <summary>Social login for guest share invite after Google/Microsoft OAuth on the client.</summary>
public record SetShareInviteSocialLoginRequest(string ShareToken, string Email, string Provider, string? IdToken = null, string? AccessToken = null);

/// <summary>First-time password for repository sign-request invite.</summary>
public record SetSignInvitePasswordRequest(string InviteToken, string Email, string Password);

/// <summary>Social login for repository sign-request invite.</summary>
public record SetSignInviteSocialLoginRequest(string InviteToken, string Email, string Provider, string? IdToken = null, string? AccessToken = null);
