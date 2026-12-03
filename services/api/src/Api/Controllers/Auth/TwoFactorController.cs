using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Auth;

/// <summary>2FA setup, enable, and disable. User must be authenticated (Azure AD, Auth0, or Ezofis JWT) and send X-Tenant-Id.</summary>
[ApiController]
[Route("api/auth/2fa")]
[Authorize(Policy = AuthorizationPolicies.AnyAuthenticated)]
public sealed class TwoFactorController : ControllerBase
{
    private readonly ITwoFactorService _twoFactorService;

    public TwoFactorController(ITwoFactorService twoFactorService)
    {
        _twoFactorService = twoFactorService;
    }

    /// <summary>Start 2FA setup. Returns QR code URI and manual entry key. Scan QR with authenticator app, then call POST /enable with a code.</summary>
    [HttpPost("setup")]
    [ProducesResponseType(typeof(TotpSetupResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Setup(CancellationToken cancellationToken)
    {
        var result = await _twoFactorService.SetupAsync(cancellationToken);
        return Ok(result);
    }

    /// <summary>Enable 2FA. Verify with a code from your authenticator app (from setup).</summary>
    [HttpPost("enable")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Enable([FromBody] EnableTwoFactorRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Code))
            return BadRequest(new { error = "Code is required." });

        bool success;
        try
        {
            success = await _twoFactorService.EnableAsync(request.Code, cancellationToken);
        }
        catch (InvalidOperationException)
        {
            return BadRequest(new { error = "Setup expired. Start the setup again." });
        }
        if (!success)
            return BadRequest(new { error = "Invalid verification code." });

        return Ok(new { enabled = true });
    }

    /// <summary>Email a 6-digit code to the signed-in user. Use it with POST /email/enable, or with POST /disable when the user signs in with email codes.</summary>
    [HttpPost("email/send-code")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> SendEmailCode(CancellationToken cancellationToken)
    {
        EmailCodeResult result;
        try
        {
            result = await _twoFactorService.SendEmailCodeAsync(cancellationToken);
        }
        catch (InvalidOperationException)
        {
            return BadRequest(new { error = "We couldn't send the email. Try again later." });
        }
        if (!result.Sent)
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                error = $"Wait {result.RetryAfterSeconds} seconds before asking for another code.",
                retryAfterSeconds = result.RetryAfterSeconds,
            });

        return Ok(new { sent = true });
    }

    /// <summary>Enable 2FA with email codes at sign-in. Verify with the code from POST /email/send-code.</summary>
    [HttpPost("email/enable")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> EnableEmail([FromBody] EnableTwoFactorRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Code))
            return BadRequest(new { error = "Code is required." });

        var success = await _twoFactorService.EnableEmailAsync(request.Code, cancellationToken);
        if (!success)
            return BadRequest(new { error = "Invalid or expired code." });

        return Ok(new { enabled = true });
    }

    /// <summary>Text a 6-digit code to the signed-in user's mobile number. Use it with POST /sms/enable, or with POST /disable when the user signs in with text codes.</summary>
    [HttpPost("sms/send-code")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> SendSmsCode(CancellationToken cancellationToken)
    {
        SmsCodeResult result;
        try
        {
            result = await _twoFactorService.SendSmsCodeAsync(cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        if (!result.Sent)
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                error = $"Wait {result.RetryAfterSeconds} seconds before asking for another code.",
                retryAfterSeconds = result.RetryAfterSeconds,
            });

        return Ok(new { sent = true, to = result.To });
    }

    /// <summary>Enable 2FA with codes texted at sign-in. Verify with the code from POST /sms/send-code.</summary>
    [HttpPost("sms/enable")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> EnableSms([FromBody] EnableTwoFactorRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Code))
            return BadRequest(new { error = "Code is required." });

        var success = await _twoFactorService.EnableSmsAsync(request.Code, cancellationToken);
        if (!success)
            return BadRequest(new { error = "Invalid or expired code." });

        return Ok(new { enabled = true });
    }

    /// <summary>Disable 2FA. Requires a current code: from the authenticator app, or from POST /email/send-code or POST /sms/send-code.</summary>
    [HttpPost("disable")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> Disable([FromBody] DisableTwoFactorRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Code))
            return BadRequest(new { error = "Code is required." });

        var success = await _twoFactorService.DisableAsync(request.Code, cancellationToken);
        if (!success)
            return BadRequest(new { error = "Invalid verification code." });

        return Ok(new { disabled = true });
    }
}

/// <summary>TOTP code from authenticator app (6 digits).</summary>
public record EnableTwoFactorRequest(string Code);

/// <summary>Current TOTP code to confirm identity before disabling 2FA.</summary>
public record DisableTwoFactorRequest(string Code);
