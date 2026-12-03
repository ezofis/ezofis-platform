namespace SaaSApp.Api.Services;

/// <summary>Two-factor authentication (TOTP) setup, enable, disable, and verification.</summary>
public interface ITwoFactorService
{
    /// <summary>Start 2FA setup. Generates TOTP secret and returns QR URI. User must call EnableAsync with a code within 5 minutes.</summary>
    Task<TotpSetupResult> SetupAsync(CancellationToken cancellationToken = default);

    /// <summary>Enable 2FA. Verifies the code from authenticator app and persists the secret.</summary>
    Task<bool> EnableAsync(string code, CancellationToken cancellationToken = default);

    /// <summary>Disable 2FA. Requires a current code: from the authenticator app, or from SendEmailCodeAsync when the user signs in with email codes.</summary>
    Task<bool> DisableAsync(string code, CancellationToken cancellationToken = default);

    /// <summary>Email a 6-digit code to the signed-in user, to turn on email 2FA or to confirm turning email 2FA off.</summary>
    Task<EmailCodeResult> SendEmailCodeAsync(CancellationToken cancellationToken = default);

    /// <summary>Enable 2FA with email codes at sign-in. Verifies the code from SendEmailCodeAsync.</summary>
    Task<bool> EnableEmailAsync(string code, CancellationToken cancellationToken = default);

    /// <summary>Text a 6-digit code to the signed-in user's mobile number (same SMS sender as SLA notifications).
    /// Throws InvalidOperationException with a message for the user when there is no number or SMS is not set up.</summary>
    Task<SmsCodeResult> SendSmsCodeAsync(CancellationToken cancellationToken = default);

    /// <summary>Enable 2FA with codes texted at sign-in. Verifies the code from SendSmsCodeAsync.</summary>
    Task<bool> EnableSmsAsync(string code, CancellationToken cancellationToken = default);

    /// <summary>A new authenticator secret for the given account name, not stored anywhere yet (sign-in keeps it with the pending login).</summary>
    TotpSetupResult CreateSetup(string accountName);

    /// <summary>First sign-in with an authenticator: check the app's code against the new secret and store it on the user.</summary>
    Task<bool> EnableWithSecretAsync(string userId, string base32Secret, string code, CancellationToken cancellationToken = default);

    /// <summary>Verify TOTP code for a user. Used during login when 2FA is enabled.</summary>
    Task<bool> VerifyAsync(string userId, string code, CancellationToken cancellationToken = default);
}

/// <summary>QR code URI for authenticator app and manual entry key (base32).</summary>
public record TotpSetupResult(string QrCodeUri, string ManualEntryKey);

/// <summary>Whether the code was sent; when too soon after the last one, how many seconds to wait.</summary>
public record EmailCodeResult(bool Sent, int RetryAfterSeconds = 0);

/// <summary>Whether the text was sent and to which number (masked); when too soon after the last one, how many seconds to wait.</summary>
public record SmsCodeResult(bool Sent, string? To, int RetryAfterSeconds = 0);
