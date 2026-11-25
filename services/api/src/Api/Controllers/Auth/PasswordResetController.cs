using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.PasswordReset;

namespace SaaSApp.Api.Controllers.Auth;

/// <summary>
/// Forgot password without signing in: email a 6-digit code, verify it, then set a new password.
/// </summary>
[ApiController]
[Route("api/auth/forgot-password")]
[AllowAnonymous]
public sealed class PasswordResetController : ControllerBase
{
    /// <summary>The same words for every email, so the answer never shows whether an account exists.</summary>
    public const string RequestAcceptedMessage =
        "If this email has an account, we've sent a 6-digit code to it.";

    public const string BadCodeMessage = "That code isn't right or has expired. Check it, or ask for a new one.";

    public const string ExpiredSessionMessage = "This reset has expired. Start again to get a new code.";

    /// <summary>Values of the <c>code</c> field on a failed reset, so the web app can react to each case.</summary>
    public const string ExpiredSessionCode = "session_expired";

    public const string WeakPasswordCode = "weak_password";

    private readonly IPasswordResetService _passwordReset;

    public PasswordResetController(IPasswordResetService passwordReset)
    {
        _passwordReset = passwordReset;
    }

    /// <summary>Emails a reset code when the address has a password account. Always answers the same way.</summary>
    [HttpPost]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> RequestCode([FromBody] ForgotPasswordRequest request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Email))
            return BadRequest(new { error = "Email is required." });

        await _passwordReset.RequestCodeAsync(request.Email, cancellationToken);
        return Ok(new { message = RequestAcceptedMessage });
    }

    /// <summary>Checks the emailed code and returns a one-time reset token plus the organisations to choose from.</summary>
    [HttpPost("verify")]
    [ProducesResponseType(typeof(VerifyResetCodeResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> VerifyCode([FromBody] VerifyResetCodeRequest request, CancellationToken cancellationToken)
    {
        var result = await _passwordReset.VerifyCodeAsync(request.Email, request.Code, cancellationToken);
        if (!result.Success || result.ResetToken == null)
            return BadRequest(new { error = BadCodeMessage });

        return Ok(new VerifyResetCodeResponse(
            result.ResetToken,
            result.Organisations.Select(o => new ResetOrganisationItem(o.TenantId, o.Name)).ToList()));
    }

    /// <summary>Sets the new password in the chosen organisation. The reset token works once.</summary>
    [HttpPost("reset")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Reset([FromBody] ResetPasswordRequest request, CancellationToken cancellationToken)
    {
        var result = await _passwordReset.ResetPasswordAsync(
            request.Email,
            request.ResetToken,
            request.TenantId,
            request.NewPassword,
            cancellationToken);

        return result.Outcome switch
        {
            ResetPasswordOutcome.Success => Ok(new { message = "Your password has been changed. Sign in with the new one." }),
            ResetPasswordOutcome.WeakPassword => BadRequest(new { error = result.Message, code = WeakPasswordCode }),
            _ => BadRequest(new { error = ExpiredSessionMessage, code = ExpiredSessionCode }),
        };
    }
}

public sealed record ForgotPasswordRequest(string? Email);

public sealed record VerifyResetCodeRequest(string? Email, string? Code);

public sealed record ResetPasswordRequest(string? Email, string? ResetToken, Guid TenantId, string? NewPassword);

public sealed record ResetOrganisationItem(Guid TenantId, string Name);

public sealed record VerifyResetCodeResponse(string ResetToken, IReadOnlyList<ResetOrganisationItem> Organisations);
