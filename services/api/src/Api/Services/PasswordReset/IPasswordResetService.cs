namespace SaaSApp.Api.Services.PasswordReset;

/// <summary>An organisation where the email has an Ezofis password account.</summary>
public sealed record ResetOrganisation(Guid TenantId, string Name);

public sealed record VerifyResetCodeResult(
    bool Success,
    string? ResetToken,
    IReadOnlyList<ResetOrganisation> Organisations);

public enum ResetPasswordOutcome
{
    Success,
    /// <summary>The reset session is unknown, expired, already used, or for another email.</summary>
    InvalidSession,
    WeakPassword,
    /// <summary>The chosen organisation has no password account for this email.</summary>
    AccountNotFound,
}

public sealed record ResetPasswordResult(ResetPasswordOutcome Outcome, string? Message = null)
{
    public bool Success => Outcome == ResetPasswordOutcome.Success;
}

/// <summary>
/// Forgot-password with an emailed 6-digit code: request a code, verify it, then set a new password.
/// </summary>
public interface IPasswordResetService
{
    /// <summary>
    /// Emails a code when the address has a password account. It always completes the same way, so the
    /// caller cannot learn which addresses have accounts.
    /// </summary>
    Task RequestCodeAsync(string? email, CancellationToken cancellationToken);

    /// <summary>Checks the code. On success the code is used up and a one-time reset token is returned.</summary>
    Task<VerifyResetCodeResult> VerifyCodeAsync(string? email, string? code, CancellationToken cancellationToken);

    /// <summary>Sets the new password in the chosen organisation. The reset token works once.</summary>
    Task<ResetPasswordResult> ResetPasswordAsync(
        string? email,
        string? resetToken,
        Guid tenantId,
        string? newPassword,
        CancellationToken cancellationToken);
}

/// <summary>Finds password accounts for an email and changes their password.</summary>
public interface IPasswordResetDirectory
{
    Task<IReadOnlyList<ResetOrganisation>> FindAccountsAsync(string email, CancellationToken cancellationToken);

    /// <summary>Returns false when there is no password account for the email in that organisation.</summary>
    Task<bool> SetPasswordAsync(Guid tenantId, string email, string newPassword, CancellationToken cancellationToken);
}

/// <summary>Sends the reset code by email.</summary>
public interface IPasswordResetMailer
{
    Task SendCodeAsync(string email, string code, CancellationToken cancellationToken);
}
