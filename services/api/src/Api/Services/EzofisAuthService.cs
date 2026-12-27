using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using BCrypt.Net;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.IdentityModel.Tokens;
using SaaSApp.Api.Configuration;
using SaaSApp.Api.Services.RefreshTokens;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.Services;

/// <summary>Ezofis email/password login with BCrypt and optional 2FA. Issues JWT when successful.</summary>
public sealed class EzofisAuthService : IEzofisAuthService
{
    private const string PendingLoginCacheKeyPrefix = "2fa_login_";
    private const string MfaMethodEmailOtp = SaaSApp.Users.Domain.Entities.User.MfaMethodEmailOtp;
    private const string MfaMethodSmsOtp = SaaSApp.Users.Domain.Entities.User.MfaMethodSmsOtp;
    private const string MfaMethodAuthenticatorOtp = SaaSApp.Users.Domain.Entities.User.MfaMethodAuthenticatorOtp;
    /// <summary>Authenticator chosen but not linked yet: sign-in shows a QR code and links the app with its first code.</summary>
    private const string MfaMethodAuthenticatorSetup = "Authenticator Setup";
    private static readonly TimeSpan PendingLoginExpiry = TimeSpan.FromMinutes(5);
    /// <summary>Longer for a first sign-in that links an authenticator: installing the app and scanning take time.</summary>
    private static readonly TimeSpan PendingSetupExpiry = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan AccessTokenExpiry = TimeSpan.FromDays(1);

    private readonly IUserRepository _userRepository;
    private readonly IShareGuestUserProvisioningService _guestProvisioning;
    private readonly IRepositoryItemShareService _shareService;
    private readonly IRepositorySignRequestService _signRequestService;
    private readonly ITwoFactorService _twoFactorService;
    private readonly ILoginEmailOtpService _loginEmailOtp;
    private readonly ILoginSmsOtpService _loginSmsOtp;
    private readonly ISocialTokenVerifier _socialTokenVerifier;
    private readonly IMemoryCache _cache;
    private readonly IConfiguration _configuration;
    private readonly LoginHistoryStore _loginHistory;
    private readonly IRefreshTokenService _refreshTokens;

    private sealed record PendingTwoFactorLogin(
        string UserId,
        Guid TenantId,
        string Method,
        string? EmailOtp,
        string? LoggedFrom,
        string? IpAddress,
        string? UserAgent,
        bool Social = false,
        string? SetupSecret = null);

    public EzofisAuthService(
        IUserRepository userRepository,
        IShareGuestUserProvisioningService guestProvisioning,
        IRepositoryItemShareService shareService,
        IRepositorySignRequestService signRequestService,
        ITwoFactorService twoFactorService,
        ILoginEmailOtpService loginEmailOtp,
        ILoginSmsOtpService loginSmsOtp,
        IMemoryCache cache,
        IConfiguration configuration,
        LoginHistoryStore loginHistory,
        ISocialTokenVerifier socialTokenVerifier,
        IRefreshTokenService refreshTokens)
    {
        _refreshTokens = refreshTokens;
        _socialTokenVerifier = socialTokenVerifier;
        _userRepository = userRepository;
        _guestProvisioning = guestProvisioning;
        _shareService = shareService;
        _signRequestService = signRequestService;
        _twoFactorService = twoFactorService;
        _loginEmailOtp = loginEmailOtp;
        _loginSmsOtp = loginSmsOtp;
        _cache = cache;
        _configuration = configuration;
        _loginHistory = loginHistory;
    }

    public async Task<bool?> VerifyOwnPasswordAsync(
        Guid userId,
        Guid tenantId,
        string password,
        CancellationToken cancellationToken = default)
    {
        var user = await _userRepository.GetByIdAsync(userId, cancellationToken);
        if (user == null || user.TenantId != tenantId)
            return false;
        if (string.IsNullOrEmpty(user.PasswordHash))
            return null;
        if (string.IsNullOrEmpty(password))
            return false;
        try
        {
            return BCrypt.Net.BCrypt.Verify(password, user.PasswordHash);
        }
        catch (SaltParseException)
        {
            return false;
        }
    }

    public async Task<LoginResult> LoginAsync(
        string email,
        string password,
        Guid tenantId,
        string? loggedFrom = null,
        string? ipAddress = null,
        string? userAgent = null,
        CancellationToken cancellationToken = default,
        string? shareToken = null,
        string? signInviteToken = null)
    {
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");

        // The sign-in box takes an email or a username (the LoginName an admin gives a user).
        var user = await _userRepository.GetByEmailAsync(email.Trim(), cancellationToken)
                   ?? await _userRepository.GetByLoginNameAsync(email, cancellationToken);
        if (user == null)
            throw new UnauthorizedAccessException("Invalid email or password.");

        if (user.TenantId != tenantId)
            throw new UnauthorizedAccessException("Invalid email or password.");

        // External users (share and sign-request guests) do not use the app: only a link sent to them signs them in.
        if (IsExternalUser(user))
            await RequireGuestLinkAsync(user, tenantId, shareToken, signInviteToken, cancellationToken);

        // Before the password check: a user moved to Google or Microsoft keeps the old hash, and it must not be a second way in.
        if (MustSignInWithProvider(user))
            throw new UnauthorizedAccessException($"You should login with {DescribeExpectedProvider(user)}.");

        if (string.IsNullOrEmpty(user.PasswordHash))
        {
            if (!IsEzofisPasswordUser(user))
                throw new UnauthorizedAccessException($"You should login with {DescribeExpectedProvider(user)}.");

            return new LoginRequiresPasswordSetup(
                tenantId,
                user.Id,
                user.Email,
                ShareToken: null);
        }

        if (string.IsNullOrWhiteSpace(password))
            throw new ArgumentException("Password is required.");

        try
        {
            if (!BCrypt.Net.BCrypt.Verify(password, user.PasswordHash))
                throw new UnauthorizedAccessException("Invalid email or password.");
        }
        catch (SaltParseException)
        {
            throw new UnauthorizedAccessException("Invalid email or password.");
        }

        if (user.TwoFactorAuthentication)
            return await StartTwoFactorAsync(user, tenantId, loggedFrom, ipAddress, userAgent, social: false, cancellationToken);

        var success = BuildLoginSuccess(user, tenantId, AuthenticationMethods.PasswordOnly);
        await RecordLoginHistoryAsync(user.Id, tenantId, user.Email, loggedFrom, ipAddress, userAgent, cancellationToken);
        return await WithRefreshTokenAsync(success, tenantId, loggedFrom, userAgent, ipAddress, AuthenticationMethods.PasswordOnly, cancellationToken);
    }

    private const string ExternalUserRefused =
        "This account can only open what was shared with it. Use the link you were sent.";

    private static bool IsExternalUser(SaaSApp.Users.Domain.Entities.User user) =>
        string.Equals(user.Role?.Trim(), SaaSApp.Users.Domain.Entities.User.RoleExternalUser, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The sign-in of an external user is allowed only with the token of a share link or sign-request invite that was
    /// sent to this same email in this same organization. Anything else is refused.
    /// </summary>
    private async Task RequireGuestLinkAsync(
        SaaSApp.Users.Domain.Entities.User user,
        Guid tenantId,
        string? shareToken,
        string? signInviteToken,
        CancellationToken cancellationToken)
    {
        if (!string.IsNullOrWhiteSpace(shareToken))
        {
            var share = await _shareService.GetPreviewAsync(shareToken.Trim(), cancellationToken);
            if (share != null
                && share.SourceTenantId == tenantId
                && string.Equals(share.RecipientEmail?.Trim(), user.Email.Trim(), StringComparison.OrdinalIgnoreCase))
                return;
        }

        if (!string.IsNullOrWhiteSpace(signInviteToken))
        {
            var invite = await _signRequestService.GetInvitePreviewAsync(signInviteToken.Trim(), cancellationToken);
            if (invite != null
                && invite.TenantId == tenantId
                && string.Equals(invite.RecipientEmail?.Trim(), user.Email.Trim(), StringComparison.OrdinalIgnoreCase))
                return;
        }

        throw new UnauthorizedAccessException(ExternalUserRefused);
    }

    public async Task<LoginResult> SetShareInvitePasswordAsync(
        string shareToken,
        string email,
        string password,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(shareToken))
            throw new ArgumentException("ShareToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(password))
            throw new ArgumentException("Password is required.");

        var preview = await _shareService.GetPreviewAsync(shareToken.Trim(), cancellationToken)
            ?? throw new UnauthorizedAccessException("Invalid or expired share link.");

        if (!preview.AutoProvisionGuest)
            throw new UnauthorizedAccessException("This share link does not support guest password setup.");

        if (!string.Equals(preview.RecipientEmail, email.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Email does not match this share invite.");

        var tenantId = preview.SourceTenantId;
        var authInfo = await _guestProvisioning.GetShareInviteAuthInfoAsync(tenantId, email.Trim(), cancellationToken);
        if (authInfo.RequiredSocialProvider != null)
        {
            throw new UnauthorizedAccessException(
                $"This account uses {authInfo.RequiredSocialProvider} sign-in. Use POST /api/auth/share/social-login instead.");
        }

        if (!authInfo.AllowedAuthMethods.Contains("password_setup", StringComparer.OrdinalIgnoreCase))
        {
            throw new UnauthorizedAccessException("Password setup is not available for this account. Use login or social sign-in.");
        }

        var guest = await _guestProvisioning.EnsureGuestUserAsync(tenantId, email.Trim(), externalOnly: true, cancellationToken);

        var updated = await _guestProvisioning.SetFirstPasswordAsync(tenantId, email.Trim(), password, cancellationToken);
        if (!updated)
            throw new UnauthorizedAccessException("Unable to set password for this invite.");

        return new LoginSuccess(
            guest.UserId,
            GenerateJwt(guest.UserId, email.Trim().ToLowerInvariant(), email.Trim(), guest.Role, tenantId),
            "Bearer",
            (int)AccessTokenExpiry.TotalSeconds);
    }

    public async Task<LoginResult> SetShareInviteSocialLoginAsync(
        string shareToken,
        string email,
        string provider,
        SocialProof? proof,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(shareToken))
            throw new ArgumentException("ShareToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(provider))
            throw new ArgumentException("Provider is required (google or microsoft).");

        // Prove the email belongs to the caller before anything about the account is changed.
        await _socialTokenVerifier.VerifyAsync(provider, email, proof, cancellationToken);

        var preview = await _shareService.GetPreviewAsync(shareToken.Trim(), cancellationToken)
            ?? throw new UnauthorizedAccessException("Invalid or expired share link.");

        if (!preview.AutoProvisionGuest)
            throw new UnauthorizedAccessException("This share link does not support guest social login.");

        if (!string.Equals(preview.RecipientEmail, email.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Email does not match this share invite.");

        var tenantId = preview.SourceTenantId;
        var authInfo = await _guestProvisioning.GetShareInviteAuthInfoAsync(tenantId, email.Trim(), cancellationToken);
        var normalizedProvider = provider.Trim();
        if (authInfo.RequiredSocialProvider != null
            && !authInfo.RequiredSocialProvider.Equals(normalizedProvider, StringComparison.OrdinalIgnoreCase)
            && !authInfo.RequiredSocialProvider.Equals(
                normalizedProvider.Equals("office365", StringComparison.OrdinalIgnoreCase) ? "microsoft" : normalizedProvider,
                StringComparison.OrdinalIgnoreCase))
        {
            throw new UnauthorizedAccessException(
                $"This account must sign in with {authInfo.RequiredSocialProvider}.");
        }

        if (!authInfo.AllowedAuthMethods.Any(m =>
                m.Equals(normalizedProvider, StringComparison.OrdinalIgnoreCase)
                || (m.Equals("microsoft", StringComparison.OrdinalIgnoreCase)
                    && normalizedProvider.Equals("office365", StringComparison.OrdinalIgnoreCase))))
        {
            throw new UnauthorizedAccessException("Social sign-in is not available for this share invite.");
        }

        await _guestProvisioning.EnsureGuestUserAsync(tenantId, email.Trim(), externalOnly: true, cancellationToken);
        await _guestProvisioning.ConfirmGuestSocialLoginAsync(tenantId, email.Trim(), provider, cancellationToken);

        return await SocialLoginCoreAsync(email.Trim(), provider, tenantId, cancellationToken);
    }

    public async Task<LoginResult> CompleteShareInviteOtpAsync(
        string shareToken,
        string email,
        string otp,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(shareToken))
            throw new ArgumentException("ShareToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(otp))
            throw new ArgumentException("OTP is required.");

        var verified = await _shareService.VerifyShareOtpAsync(shareToken.Trim(), email.Trim(), otp.Trim(), cancellationToken);
        return await IssueGuestAccessTokenAsync(verified.TenantId, verified.Email, cancellationToken);
    }

    public async Task<LoginResult> CompleteSignInviteOtpAsync(
        string inviteToken,
        string email,
        string otp,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(inviteToken))
            throw new ArgumentException("InviteToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(otp))
            throw new ArgumentException("OTP is required.");

        var verified = await _signRequestService.VerifyInviteOtpAsync(inviteToken.Trim(), email.Trim(), otp.Trim(), cancellationToken);
        return await IssueGuestAccessTokenAsync(verified.TenantId, verified.Email, cancellationToken);
    }

    public async Task<LoginSuccess> IssueApiKeyAccessTokenAsync(
        Guid tenantId,
        string email,
        CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty)
            throw new ArgumentException("TenantId is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");

        var user = await _userRepository.GetByEmailAsync(email.Trim(), cancellationToken);
        if (user == null || user.TenantId != tenantId || user.IsDeleted)
            throw new UnauthorizedAccessException("The owner of this API key can no longer sign in.");

        return BuildLoginSuccess(user, tenantId);
    }

    public async Task<LoginResult> IssuePortalAccessTokenAsync(
        Guid tenantId,
        string email,
        CancellationToken cancellationToken = default)
    {
        if (tenantId == Guid.Empty)
            throw new ArgumentException("TenantId is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");

        const string portalRole = SaaSApp.Users.Domain.Entities.User.RoleExternalUser;
        var normalized = email.Trim().ToLowerInvariant();

        // A real tenant user whose email is on the master form signs in to the portal as a visitor:
        // same user id, but the token carries ExternalUser, never their own role. Their user row is left untouched.
        var internalUserId = await _guestProvisioning.FindInternalUserIdAsync(tenantId, email, cancellationToken);
        var userId = internalUserId
            ?? (await _guestProvisioning.EnsureGuestUserAsync(tenantId, email, externalOnly: true, cancellationToken)).UserId;

        return new LoginSuccess(
            userId,
            GenerateJwt(userId, normalized, email.Trim(), portalRole, tenantId),
            "Bearer",
            (int)AccessTokenExpiry.TotalSeconds);
    }

    private async Task<LoginSuccess> IssueGuestAccessTokenAsync(
        Guid tenantId,
        string email,
        CancellationToken cancellationToken)
    {
        var guest = await _guestProvisioning.EnsureGuestUserAsync(tenantId, email, externalOnly: true, cancellationToken);
        var normalized = email.Trim().ToLowerInvariant();
        return new LoginSuccess(
            guest.UserId,
            GenerateJwt(guest.UserId, normalized, email.Trim(), guest.Role, tenantId),
            "Bearer",
            (int)AccessTokenExpiry.TotalSeconds);
    }

    public async Task<LoginResult> SetSignInvitePasswordAsync(
        string inviteToken,
        string email,
        string password,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(inviteToken))
            throw new ArgumentException("InviteToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(password))
            throw new ArgumentException("Password is required.");

        var preview = await _signRequestService.GetInvitePreviewAsync(inviteToken.Trim(), cancellationToken)
            ?? throw new UnauthorizedAccessException("Invalid or expired sign invite.");

        if (!string.Equals(preview.RecipientEmail, email.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Email does not match this sign invite.");

        var tenantId = preview.TenantId;
        var authInfo = await _guestProvisioning.GetShareInviteAuthInfoAsync(tenantId, email.Trim(), cancellationToken);
        if (authInfo.RequiredSocialProvider != null)
        {
            throw new UnauthorizedAccessException(
                $"This account uses {authInfo.RequiredSocialProvider} sign-in. Use POST /api/auth/sign-request/social-login instead.");
        }

        if (!authInfo.AllowedAuthMethods.Contains("password_setup", StringComparer.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Password setup is not available for this account. Use login or social sign-in.");

        var guest = await _guestProvisioning.EnsureGuestUserAsync(tenantId, email.Trim(), externalOnly: true, cancellationToken);
        var updated = await _guestProvisioning.SetFirstPasswordAsync(tenantId, email.Trim(), password, cancellationToken);
        if (!updated)
            throw new UnauthorizedAccessException("Unable to set password for this invite.");

        return new LoginSuccess(
            guest.UserId,
            GenerateJwt(guest.UserId, email.Trim().ToLowerInvariant(), email.Trim(), guest.Role, tenantId),
            "Bearer",
            (int)AccessTokenExpiry.TotalSeconds);
    }

    public async Task<LoginResult> SetSignInviteSocialLoginAsync(
        string inviteToken,
        string email,
        string provider,
        SocialProof? proof,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(inviteToken))
            throw new ArgumentException("InviteToken is required.");
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");
        if (string.IsNullOrWhiteSpace(provider))
            throw new ArgumentException("Provider is required (google or microsoft).");

        // Prove the email belongs to the caller before anything about the account is changed.
        await _socialTokenVerifier.VerifyAsync(provider, email, proof, cancellationToken);

        var preview = await _signRequestService.GetInvitePreviewAsync(inviteToken.Trim(), cancellationToken)
            ?? throw new UnauthorizedAccessException("Invalid or expired sign invite.");

        if (!string.Equals(preview.RecipientEmail, email.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Email does not match this sign invite.");

        var tenantId = preview.TenantId;
        var authInfo = await _guestProvisioning.GetShareInviteAuthInfoAsync(tenantId, email.Trim(), cancellationToken);
        var normalizedProvider = provider.Trim();
        if (authInfo.RequiredSocialProvider != null
            && !authInfo.RequiredSocialProvider.Equals(normalizedProvider, StringComparison.OrdinalIgnoreCase)
            && !authInfo.RequiredSocialProvider.Equals(
                normalizedProvider.Equals("office365", StringComparison.OrdinalIgnoreCase) ? "microsoft" : normalizedProvider,
                StringComparison.OrdinalIgnoreCase))
        {
            throw new UnauthorizedAccessException(
                $"This account must sign in with {authInfo.RequiredSocialProvider}.");
        }

        if (!authInfo.AllowedAuthMethods.Any(m =>
                m.Equals(normalizedProvider, StringComparison.OrdinalIgnoreCase)
                || (m.Equals("microsoft", StringComparison.OrdinalIgnoreCase)
                    && normalizedProvider.Equals("office365", StringComparison.OrdinalIgnoreCase))))
        {
            throw new UnauthorizedAccessException("Social sign-in is not available for this sign invite.");
        }

        await _guestProvisioning.EnsureGuestUserAsync(tenantId, email.Trim(), externalOnly: true, cancellationToken);
        await _guestProvisioning.ConfirmGuestSocialLoginAsync(tenantId, email.Trim(), provider, cancellationToken);
        return await SocialLoginCoreAsync(email.Trim(), provider, tenantId, cancellationToken);
    }

    public async Task<LoginResult> CompleteTwoFactorAsync(string tempToken, string code, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(tempToken) || string.IsNullOrEmpty(code))
            throw new ArgumentException("TempToken and code are required.");

        var cached = _cache.Get<PendingTwoFactorLogin>(PendingLoginCacheKeyPrefix + tempToken);
        if (cached is null)
            throw new UnauthorizedAccessException("Session expired. Please login again.");

        var codeTrimmed = code.Trim().Replace(" ", "", StringComparison.Ordinal);
        var verified = false;
        if (string.Equals(cached.Method, MfaMethodAuthenticatorSetup, StringComparison.Ordinal))
        {
            verified = await _twoFactorService.EnableWithSecretAsync(cached.UserId, cached.SetupSecret ?? "", codeTrimmed, cancellationToken);
        }
        else if (string.Equals(cached.Method, MfaMethodEmailOtp, StringComparison.OrdinalIgnoreCase)
            || string.Equals(cached.Method, MfaMethodSmsOtp, StringComparison.OrdinalIgnoreCase))
        {
            verified = !string.IsNullOrEmpty(cached.EmailOtp)
                && string.Equals(cached.EmailOtp, codeTrimmed, StringComparison.Ordinal);
        }
        else
        {
            verified = await _twoFactorService.VerifyAsync(cached.UserId, codeTrimmed, cancellationToken);
        }

        if (!verified)
            throw new UnauthorizedAccessException("Invalid verification code.");

        _cache.Remove(PendingLoginCacheKeyPrefix + tempToken);

        var user = await _userRepository.GetByIdAsync(Guid.Parse(cached.UserId), cancellationToken);
        if (user == null)
            throw new UnauthorizedAccessException("User not found.");

        // Password and the second step both passed: the only place a token gets the two-step claim.
        // A Google / Microsoft sign-in had no password, so it keeps the claims of a normal social sign-in.
        var amr = cached.Social ? null : AuthenticationMethods.PasswordAndSecondStep;
        var success = BuildLoginSuccess(user, cached.TenantId, amr);
        await RecordLoginHistoryAsync(
                user.Id, cached.TenantId, user.Email, cached.LoggedFrom, cached.IpAddress, cached.UserAgent, cancellationToken);
        return await WithRefreshTokenAsync(
            success, cached.TenantId, cached.LoggedFrom, cached.UserAgent, cached.IpAddress, amr, cancellationToken);
    }

    private async Task RecordLoginHistoryAsync(
        Guid userId,
        Guid tenantId,
        string? email,
        string? loggedFrom,
        string? ipAddress,
        string? userAgent,
        CancellationToken cancellationToken)
    {
        await _loginHistory.InsertAsync(
            new LoginHistoryInsertRequest
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                UserId = userId,
                Email = email,
                LoggedFrom = loggedFrom,
                IpAddress = ipAddress,
                UserAgent = userAgent,
                CreatedAtUtc = DateTime.UtcNow
            },
            cancellationToken);
    }

    private static string ResolveMfaMethod(SaaSApp.Users.Domain.Entities.User user)
    {
        var method = user.MfaMethods?.Trim();
        if (string.Equals(method, MfaMethodEmailOtp, StringComparison.OrdinalIgnoreCase))
            return MfaMethodEmailOtp;
        // Authenticator chosen but not linked yet (an admin picked it in User Management): link it at this sign-in.
        if (string.Equals(method, MfaMethodAuthenticatorOtp, StringComparison.OrdinalIgnoreCase)
            || string.Equals(method, "Authenticator App", StringComparison.OrdinalIgnoreCase))
            return string.IsNullOrWhiteSpace(user.TotpSecretEncrypted) ? MfaMethodAuthenticatorSetup : MfaMethodAuthenticatorOtp;
        if (string.Equals(method, MfaMethodSmsOtp, StringComparison.OrdinalIgnoreCase))
            return MfaMethodSmsOtp;

        // Legacy: MFA flag on with no method — email OTP when no authenticator secret is stored.
        if (string.IsNullOrWhiteSpace(user.TotpSecretEncrypted))
            return MfaMethodEmailOtp;

        return MfaMethodAuthenticatorOtp;
    }

    public async Task<LoginResult> SocialLoginAsync(
        string email,
        string provider,
        Guid tenantId,
        SocialProof? proof,
        CancellationToken cancellationToken = default,
        string? loggedFrom = null)
    {
        if (string.IsNullOrWhiteSpace(email))
            throw new ArgumentException("Email is required.");

        if (string.IsNullOrWhiteSpace(provider))
            throw new ArgumentException("Provider is required (google or microsoft).");

        // The email must be proven by a Google / Microsoft token; an email alone never signs anyone in.
        await _socialTokenVerifier.VerifyAsync(provider, email, proof, cancellationToken);

        // External users (share and sign-request guests) do not use the app. They sign in with Google or Microsoft only
        // from their own link (share/social-login, sign-request/social-login), never here.
        var existing = await _userRepository.GetByEmailAsync(email.Trim(), cancellationToken);
        if (existing != null && existing.TenantId == tenantId && IsExternalUser(existing))
            throw new UnauthorizedAccessException(ExternalUserRefused);

        var result = await SocialLoginCoreAsync(email, provider, tenantId, cancellationToken);
        if (result is not LoginSuccess success)
            return result;

        // Google / Microsoft proved the email; a user with 2FA on still enters their code before getting a token.
        var user = await _userRepository.GetByIdAsync(success.UserId, cancellationToken);
        if (user is { TwoFactorAuthentication: true })
            return await StartTwoFactorAsync(user, tenantId, loggedFrom, null, null, social: true, cancellationToken);

        // A Google / Microsoft sign-in counts in the login history and reports like a password one.
        await RecordLoginHistoryAsync(success.UserId, tenantId, email.Trim(), loggedFrom, null, null, cancellationToken);
        return await WithRefreshTokenAsync(success, tenantId, loggedFrom, null, null, null, cancellationToken);
    }

    public async Task<LoginSuccess> RefreshAsync(
        string refreshToken,
        Guid tenantId,
        string? ipAddress = null,
        string? userAgent = null,
        CancellationToken cancellationToken = default)
    {
        const string ended = "Your session has ended. Sign in again.";
        if (string.IsNullOrWhiteSpace(refreshToken))
            throw new ArgumentException("RefreshToken is required.");

        var rotation = await _refreshTokens.RotateAsync(tenantId, refreshToken, userAgent, ipAddress, cancellationToken)
            ?? throw new UnauthorizedAccessException(ended);

        // The user must still be able to sign in here (not deleted, still in this organization).
        var user = await _userRepository.GetByIdAsync(rotation.UserId, cancellationToken);
        if (user == null || user.TenantId != tenantId)
        {
            await _refreshTokens.RevokeChainAsync(tenantId, rotation.Next.Token, cancellationToken);
            throw new UnauthorizedAccessException(ended);
        }

        // The refresh keeps exactly what the original sign-in had: never more (a password-only sign-in is not upgraded), never less.
        return BuildLoginSuccess(user, tenantId, rotation.Amr) with
        {
            RefreshToken = rotation.Next.Token,
            RefreshExpiresIn = rotation.Next.ExpiresInSeconds,
        };
    }

    public Task RevokeRefreshTokenAsync(string refreshToken, Guid tenantId, CancellationToken cancellationToken = default) =>
        _refreshTokens.RevokeAsync(tenantId, refreshToken ?? string.Empty, cancellationToken);

    /// <summary>Adds a refresh token to a mobile sign-in when refresh tokens are on; otherwise returns the sign-in unchanged.</summary>
    private async Task<LoginSuccess> WithRefreshTokenAsync(
        LoginSuccess success, Guid tenantId, string? loggedFrom, string? userAgent, string? ipAddress,
        IReadOnlyList<string>? amr, CancellationToken cancellationToken)
    {
        var issued = await _refreshTokens.IssueForSignInAsync(tenantId, success.UserId, loggedFrom, userAgent, ipAddress, cancellationToken, amr);
        return issued is null ? success : success with { RefreshToken = issued.Token, RefreshExpiresIn = issued.ExpiresInSeconds };
    }

    /// <summary>The first step passed and the user has 2FA on: keep the sign-in pending (and email the code for email 2FA)
    /// until POST /2fa/complete checks the second step.</summary>
    private async Task<LoginRequiresTwoFactor> StartTwoFactorAsync(
        SaaSApp.Users.Domain.Entities.User user,
        Guid tenantId,
        string? loggedFrom,
        string? ipAddress,
        string? userAgent,
        bool social,
        CancellationToken cancellationToken)
    {
        var method = ResolveMfaMethod(user);
        var tempToken = Guid.NewGuid().ToString("N");
        string? emailOtp = null;
        string? message = null;
        TotpSetupResult? setup = null;

        if (string.Equals(method, MfaMethodAuthenticatorSetup, StringComparison.Ordinal))
        {
            setup = _twoFactorService.CreateSetup(user.Email);
            message = "Link your authenticator app";
        }

        if (string.Equals(method, MfaMethodSmsOtp, StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                emailOtp = await _loginSmsOtp.SendCodeAsync(user, "sign-in", cancellationToken);
                message = "OTP sent to mobile " + LoginSmsOtpService.Mask(_loginSmsOtp.PhoneOf(user)!);
            }
            catch (InvalidOperationException)
            {
                // No number, SMS not set up, or the provider refused: email the code so the user is not locked out.
                method = MfaMethodEmailOtp;
            }
        }

        if (string.Equals(method, MfaMethodEmailOtp, StringComparison.OrdinalIgnoreCase))
        {
            emailOtp = await _loginEmailOtp.SendLoginOtpAsync(user.Email, user.DisplayName, cancellationToken);
            message = "OTP sent to email";
        }

        _cache.Set(
            PendingLoginCacheKeyPrefix + tempToken,
            new PendingTwoFactorLogin(user.Id.ToString(), tenantId, method, emailOtp, loggedFrom, ipAddress, userAgent, social, setup?.ManualEntryKey),
            setup == null ? PendingLoginExpiry : PendingSetupExpiry);

        return new LoginRequiresTwoFactor(
            tempToken,
            tenantId,
            user.Id,
            (int)(setup == null ? PendingLoginExpiry : PendingSetupExpiry).TotalSeconds,
            method,
            message,
            setup?.QrCodeUri,
            setup?.ManualEntryKey);
    }

    private async Task<LoginResult> SocialLoginCoreAsync(
        string email,
        string provider,
        Guid tenantId,
        CancellationToken cancellationToken)
    {

        var normalizedProvider = NormalizeSocialProvider(provider);
        if (normalizedProvider is null)
            throw new ArgumentException("Provider must be google or microsoft.");

        // Same text for "no such user" and "user of another organization", so it does not say which emails exist.
        const string noAccount =
            "No account found for this email. Use the email you signed up with.";

        var user = await _userRepository.GetByEmailAsync(email.Trim(), cancellationToken);
        if (user == null)
            throw new UnauthorizedAccessException(noAccount);

        if (user.TenantId != tenantId)
            throw new UnauthorizedAccessException(noAccount);

        if (IsEzofisPasswordUser(user))
        {
            if (!string.IsNullOrEmpty(user.PasswordHash))
                throw new UnauthorizedAccessException("You should login with password.");

            // Invited by a share and no sign-in chosen yet: the provider already proved the email,
            // so link this provider (as the share setup page does) and sign in.
            await _guestProvisioning.ConfirmGuestSocialLoginAsync(tenantId, user.Email, normalizedProvider, cancellationToken);
            user = await _userRepository.GetByIdAsync(user.Id, cancellationToken)
                ?? throw new UnauthorizedAccessException(noAccount);
        }

        if (!MatchesSocialProvider(user, normalizedProvider))
            throw new UnauthorizedAccessException($"You should login with {DescribeExpectedProvider(user)}.");

        return BuildLoginSuccess(user, tenantId);
    }

    private LoginSuccess BuildLoginSuccess(
        SaaSApp.Users.Domain.Entities.User user, Guid tenantId, IReadOnlyList<string>? amr = null)
    {
        var safeEmail = user.Email?.Trim();
        if (string.IsNullOrWhiteSpace(safeEmail))
            throw new InvalidOperationException("User email is missing.");

        var safeDisplayName = string.IsNullOrWhiteSpace(user.DisplayName) ? safeEmail : user.DisplayName;
        // Administrator and the old owner role TenantAdmin are both the one admin role, Admin.
        var safeRole = string.IsNullOrWhiteSpace(user.Role) ? "User" : SaaSApp.Users.Domain.Entities.User.NormalizeRole(user.Role);

        return new LoginSuccess(
            user.Id,
            GenerateJwt(user.Id, safeEmail, safeDisplayName, safeRole, tenantId, amr),
            "Bearer",
            (int)AccessTokenExpiry.TotalSeconds);
    }

    private static string? NormalizeSocialProvider(string provider)
    {
        var value = provider.Trim();
        if (value.Equals("google", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("GOOGLE", StringComparison.OrdinalIgnoreCase))
            return "google";

        if (value.Equals("microsoft", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("MICROSOFT", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("office365", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("Office365", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("OFFICE365", StringComparison.OrdinalIgnoreCase))
            return "microsoft";

        return null;
    }

    private static bool IsEzofisPasswordUser(SaaSApp.Users.Domain.Entities.User user)
    {
        var loginType = user.LoginType?.Trim();
        var authStrategy = user.AuthStrategy?.Trim();

        var isEzofisLoginType = string.IsNullOrWhiteSpace(loginType) ||
            loginType.Equals("EZOFIS", StringComparison.OrdinalIgnoreCase) ||
            loginType.Equals("Ezofis", StringComparison.OrdinalIgnoreCase);

        var isEzofisStrategy = string.IsNullOrWhiteSpace(authStrategy) ||
            authStrategy.Equals(SaaSApp.Users.Domain.Entities.User.AuthStrategyEzofis, StringComparison.OrdinalIgnoreCase);

        return isEzofisLoginType && isEzofisStrategy;
    }

    /// <summary>
    /// True when the account signs in with Google or Microsoft only. The login type, which admins set and see, decides; the older
    /// auth strategy counts only when there is no login type, so a user moved back to Password is not locked out by a stale one.
    /// Everyone refused here is accepted by <see cref="SocialLoginAsync"/> with the provider named.
    /// </summary>
    internal static bool MustSignInWithProvider(SaaSApp.Users.Domain.Entities.User user)
    {
        var method = string.IsNullOrWhiteSpace(user.LoginType) ? user.AuthStrategy : user.LoginType;
        return method?.Trim().ToUpperInvariant() is
            "GOOGLE" or "GOOGLESSO" or
            "MICROSOFT" or "OFFICE365" or "MS ENTRA ID" or "MICROSOFT ENTRA ID";
    }

    private static bool MatchesSocialProvider(SaaSApp.Users.Domain.Entities.User user, string normalizedProvider)
    {
        var loginType = user.LoginType?.Trim() ?? string.Empty;
        var authStrategy = user.AuthStrategy?.Trim() ?? string.Empty;

        if (normalizedProvider == "google")
        {
            return loginType.Equals("GOOGLE", StringComparison.OrdinalIgnoreCase) ||
                   loginType.Equals("Google", StringComparison.OrdinalIgnoreCase) ||
                   // Canonical LoginType stored by CreateUser/UpdateUser validation.
                   loginType.Equals("GoogleSSO", StringComparison.OrdinalIgnoreCase) ||
                   authStrategy.Equals(SaaSApp.Users.Domain.Entities.User.AuthStrategyGoogle, StringComparison.OrdinalIgnoreCase);
        }

        return loginType.Equals("MICROSOFT", StringComparison.OrdinalIgnoreCase) ||
               loginType.Equals("Microsoft", StringComparison.OrdinalIgnoreCase) ||
               loginType.Equals("OFFICE365", StringComparison.OrdinalIgnoreCase) ||
               loginType.Equals("Office365", StringComparison.OrdinalIgnoreCase) ||
               // Canonical LoginType stored by CreateUser/UpdateUser validation
               // ("MS Entra ID" in UserCreateValidation). Without this, every
               // Entra user was rejected with "You should login with MS Entra ID."
               loginType.Equals("MS Entra ID", StringComparison.OrdinalIgnoreCase) ||
               loginType.Equals("Microsoft Entra ID", StringComparison.OrdinalIgnoreCase) ||
               authStrategy.Equals(SaaSApp.Users.Domain.Entities.User.AuthStrategyOffice365, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>The sign-in method to name in "You should login with ...": plain "Google" / "Microsoft", not the stored code (GoogleSSO, MS Entra ID ...).</summary>
    private static string DescribeExpectedProvider(SaaSApp.Users.Domain.Entities.User user)
    {
        if (MatchesSocialProvider(user, "google"))
            return "Google";

        if (MatchesSocialProvider(user, "microsoft"))
            return "Microsoft";

        if (!string.IsNullOrWhiteSpace(user.LoginType))
            return user.LoginType;

        return user.AuthStrategy ?? "social provider";
    }

    /// <summary>The claims of an access token. Public so the claim rules can be tested without signing a token.</summary>
    public static List<Claim> BuildClaims(
        Guid userId, string email, string displayName, string role, Guid tenantId, IReadOnlyList<string>? amr = null)
    {
        // One admin role: the old owner role name (TenantAdmin) still found on users not migrated yet is issued as "Admin",
        // so every [Authorize(Policy = Admin)] / IsInRole("Admin") check sees the same role for every admin.
        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, userId.ToString()),
            new(JwtRegisteredClaimNames.Email, email),
            new("name", displayName),
            new("role", SaaSApp.Users.Domain.Entities.User.NormalizeRole(role)),
            new("tid", tenantId.ToString())
        };

        // How the person signed in (RFC 8176). Only password logins by this API carry it; see AuthenticationMethods.
        if (amr is not null)
            claims.AddRange(amr.Select(m => new Claim(AuthenticationMethods.ClaimType, m)));

        return claims;
    }

    private string GenerateJwt(
        Guid userId, string email, string displayName, string role, Guid tenantId, IReadOnlyList<string>? amr = null)
    {
        var key = EzofisAuthConfiguration.ResolveSigningKey(_configuration);
        if (string.IsNullOrEmpty(key))
            throw new InvalidOperationException("EzofisAuth:SigningKey not configured.");

        var keyBytes = Encoding.UTF8.GetBytes(key);
        if (keyBytes.Length < 32)
            throw new InvalidOperationException("EzofisAuth:SigningKey must be at least 32 characters.");

        var signingKey = new SymmetricSecurityKey(keyBytes);
        var credentials = new SigningCredentials(signingKey, SecurityAlgorithms.HmacSha256);

        var issuer = EzofisAuthConfiguration.ResolveIssuer(_configuration);
        var audience = EzofisAuthConfiguration.ResolveAudience(_configuration);

        var claims = BuildClaims(userId, email, displayName, role, tenantId, amr);

        var token = new JwtSecurityToken(
            issuer,
            audience,
            claims,
            expires: DateTime.UtcNow.Add(AccessTokenExpiry),
            signingCredentials: credentials);

        try
        {
            return new JwtSecurityTokenHandler().WriteToken(token);
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException($"JWT issuance failed: {ex.Message}", ex);
        }
    }
}
