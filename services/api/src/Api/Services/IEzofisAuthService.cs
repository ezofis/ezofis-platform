using System.Text.Json.Serialization;

namespace SaaSApp.Api.Services;

/// <summary>Ezofis email/password authentication with optional 2FA.</summary>
public interface IEzofisAuthService
{
    /// <summary>Login with email and password. Returns JWT or LoginRequiresTwoFactor if 2FA enabled.</summary>
    /// <param name="loggedFrom">Client-supplied login channel, e.g. WEB or MOBILE. Recorded against the login history row.</param>
    /// <summary>
    /// Checks the signed-in user's own password (workflow actions whose connection asks for it).
    /// True/false for password users; null when the user has no password (signs in with SSO).
    /// </summary>
    Task<bool?> VerifyOwnPasswordAsync(Guid userId, Guid tenantId, string password, CancellationToken cancellationToken = default) =>
        Task.FromResult<bool?>(false);

    /// <param name="shareToken">A share link's token. An external user (share / sign-request guest) can sign in here only with the token of a link sent to their own email.</param>
    /// <param name="signInviteToken">A sign-request invite's token, used the same way.</param>
    Task<LoginResult> LoginAsync(
        string email,
        string password,
        Guid tenantId,
        string? loggedFrom = null,
        string? ipAddress = null,
        string? userAgent = null,
        CancellationToken cancellationToken = default,
        string? shareToken = null,
        string? signInviteToken = null);

    /// <summary>Complete login after 2FA. Verifies authenticator TOTP or email OTP and returns JWT.</summary>
    Task<LoginResult> CompleteTwoFactorAsync(string tempToken, string code, CancellationToken cancellationToken = default);

    /// <summary>Social login (Google / Microsoft). The email must be proven by the provider's token in <paramref name="proof"/>.</summary>
    Task<LoginResult> SocialLoginAsync(string email, string provider, Guid tenantId, SocialProof? proof, CancellationToken cancellationToken = default, string? loggedFrom = null);

    /// <summary>
    /// Access token for the owner of a valid V6 API Playground key. The caller must already have checked the key
    /// (active, not expired, belongs to <paramref name="tenantId"/>). No password is involved. The tenant connection
    /// for <paramref name="tenantId"/> must be set on this scope. Throws <see cref="UnauthorizedAccessException"/>
    /// when the user no longer exists in that tenant or is deleted.
    /// </summary>
    Task<LoginSuccess> IssueApiKeyAccessTokenAsync(Guid tenantId, string email, CancellationToken cancellationToken = default);

    /// <summary>
    /// Mobile refresh token → new access token and new refresh token (the old one stops working).
    /// Throws <see cref="UnauthorizedAccessException"/> when the token is unknown, expired or revoked, or the user can't sign in any more.
    /// </summary>
    Task<LoginSuccess> RefreshAsync(string refreshToken, Guid tenantId, string? ipAddress = null, string? userAgent = null, CancellationToken cancellationToken = default);

    /// <summary>Ends the sign-in a refresh token belongs to (mobile sign-out). Unknown tokens are ignored.</summary>
    Task RevokeRefreshTokenAsync(string refreshToken, Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>
    /// First-time password for a workflow/repository guest share invite (EZOFIS users only).
    /// Validates shareToken + email, sets password, returns JWT.
    /// </summary>
    Task<LoginResult> SetShareInvitePasswordAsync(
        string shareToken,
        string email,
        string password,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Social login for a share invite (Google / Microsoft). Validates shareToken + email + provider.
    /// No X-Tenant-Id required — tenant is resolved from the share token.
    /// </summary>
    Task<LoginResult> SetShareInviteSocialLoginAsync(
        string shareToken,
        string email,
        string provider,
        SocialProof? proof,
        CancellationToken cancellationToken = default);

    /// <summary>First-time password for a repository sign-request invite. Tenant resolved from invite token.</summary>
    Task<LoginResult> SetSignInvitePasswordAsync(
        string inviteToken,
        string email,
        string password,
        CancellationToken cancellationToken = default);

    /// <summary>Social login for a repository sign-request invite. Tenant resolved from invite token.</summary>
    Task<LoginResult> SetSignInviteSocialLoginAsync(
        string inviteToken,
        string email,
        string provider,
        SocialProof? proof,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Issues an API access token for a portal visitor who was already verified against the portal's master form.
    /// The visitor becomes (or stays) an ExternalUser of the tenant. An email that belongs to a real tenant user
    /// signs in with that user's id, but the token always carries the ExternalUser role, so a master record can
    /// never sign in as staff or an admin. The real user's row is not changed.
    /// </summary>
    Task<LoginResult> IssuePortalAccessTokenAsync(
        Guid tenantId,
        string email,
        CancellationToken cancellationToken = default);

    /// <summary>After a correct sign-invite OTP, issue the same API access token as share login.</summary>
    Task<LoginResult> CompleteSignInviteOtpAsync(
        string inviteToken,
        string email,
        string otp,
        CancellationToken cancellationToken = default);

    /// <summary>After a correct document-share OTP, issue the same API access token as share login.</summary>
    Task<LoginResult> CompleteShareInviteOtpAsync(
        string shareToken,
        string email,
        string otp,
        CancellationToken cancellationToken = default);
}

/// <summary>Result of Ezofis login: success, 2FA required, or first-time password setup.</summary>
public abstract record LoginResult;

/// <summary>Login succeeded. Use AccessToken in Authorization: Bearer header.</summary>
/// <summary>Signed in. <see cref="RefreshToken"/> is only sent for mobile sign-ins when refresh tokens are on (EzofisAuth:RefreshTokens).</summary>
public sealed record LoginSuccess(
    Guid UserId,
    string AccessToken,
    string TokenType,
    int ExpiresIn,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RefreshToken = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? RefreshExpiresIn = null) : LoginResult;

/// <summary>2FA required. Call POST /api/auth/2fa/complete with TempToken and code. Send X-Tenant-Id: TenantId.</summary>
/// <param name="Method">Email OTP, Mobile OTP, Authenticator OTP, or Authenticator Setup (first sign-in with an
/// authenticator that is not linked yet: scan SetupQrCodeUri, then send the app's code to /2fa/complete).</param>
/// <param name="Message">Human-readable hint (e.g. OTP sent to email).</param>
/// <param name="SetupQrCodeUri">Authenticator Setup only: otpauth URI to show as a QR code.</param>
/// <param name="SetupKey">Authenticator Setup only: the same secret for typing in by hand.</param>
public sealed record LoginRequiresTwoFactor(
    string TempToken,
    Guid TenantId,
    Guid UserId,
    int ExpiresInSeconds,
    string Method = "Authenticator OTP",
    string? Message = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SetupQrCodeUri = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SetupKey = null) : LoginResult;

/// <summary>Guest-invited user must set password first. Call POST /api/auth/share/set-password.</summary>
public sealed record LoginRequiresPasswordSetup(Guid TenantId, Guid UserId, string Email, string? ShareToken) : LoginResult;
