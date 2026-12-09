using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using OtpNet;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Domain.Entities;
using SaaSApp.Users.Infrastructure.Persistence;

namespace SaaSApp.Api.Services;

/// <summary>Two-factor TOTP implementation: setup (QR), enable, disable, verify.</summary>
public sealed class TwoFactorService : ITwoFactorService
{
    private const string SetupCacheKeyPrefix = "2fa_setup_";
    private const string EmailCodeCacheKeyPrefix = "2fa_email_";
    private const string SmsCodeCacheKeyPrefix = "2fa_sms_";
    private static readonly TimeSpan SetupCacheExpiry = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan EmailCodeExpiry = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan EmailCodeResendWait = TimeSpan.FromSeconds(30);

    /// <summary>Shown when a saved authenticator secret cannot be read and was reset.</summary>
    public const string AuthenticatorResetMessage =
        "Your authenticator app needs to be linked again. Go back to sign in, then scan the new QR code.";

    private readonly IUserRepository _userRepository;
    private readonly IServiceProvider _services;
    private readonly ILoginEmailOtpService _loginEmailOtp;
    private readonly ITenantContext _tenantContext;
    private readonly IHttpContextAccessor _httpContextAccessor;
    private readonly IMemoryCache _cache;
    private readonly IDataProtectionProvider _dataProtection;
    private readonly ILogger<TwoFactorService> _logger;

    public TwoFactorService(
        IUserRepository userRepository,
        IServiceProvider services,
        ILoginEmailOtpService loginEmailOtp,
        ITenantContext tenantContext,
        IHttpContextAccessor httpContextAccessor,
        IMemoryCache cache,
        IDataProtectionProvider dataProtection,
        ILogger<TwoFactorService> logger)
    {
        _userRepository = userRepository;
        _services = services;
        _loginEmailOtp = loginEmailOtp;
        _tenantContext = tenantContext;
        _httpContextAccessor = httpContextAccessor;
        _cache = cache;
        _dataProtection = dataProtection;
        _logger = logger;
    }

    public async Task<TotpSetupResult> SetupAsync(CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        var setup = CreateSetup(user.Email);
        _cache.Set(SetupCacheKeyPrefix + userId, setup.ManualEntryKey, SetupCacheExpiry);
        return setup;
    }

    public TotpSetupResult CreateSetup(string accountName)
    {
        var secret = new byte[20];
        RandomNumberGenerator.Fill(secret);
        var base32Secret = Base32Encoding.ToString(secret).Replace("=", "");

        const string issuer = "Ezofis";
        var qrUri = $"otpauth://totp/{Uri.EscapeDataString(issuer)}:{Uri.EscapeDataString(accountName)}?secret={base32Secret}&issuer={Uri.EscapeDataString(issuer)}&algorithm=SHA1&digits=6&period=30";
        return new TotpSetupResult(qrUri, base32Secret);
    }

    public async Task<bool> EnableWithSecretAsync(string userId, string base32Secret, string code, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(userId) || string.IsNullOrEmpty(base32Secret) || string.IsNullOrEmpty(code))
            return false;

        var secretBytes = Base32Encoding.ToBytes(base32Secret);
        if (!new Totp(secretBytes, step: 30).VerifyTotp(code.Trim().Replace(" ", ""), out _, new VerificationWindow(1, 1)))
            return false;

        var user = await _userRepository.GetByIdAsync(Guid.Parse(userId), cancellationToken);
        if (user == null)
            return false;

        user.EnableTwoFactor(_dataProtection.CreateProtector("Ezofis.Totp").Protect(Convert.ToBase64String(secretBytes)));
        _userRepository.Update(user);
        await SaveAsync(cancellationToken);
        _logger.LogInformation("Authenticator linked at sign-in for user {UserId}", userId);
        return true;
    }

    public async Task<bool> EnableAsync(string code, CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        var pendingSecret = _cache.Get<string>(SetupCacheKeyPrefix + userId);
        if (string.IsNullOrEmpty(pendingSecret))
            throw new InvalidOperationException("2FA setup expired or not started. Call POST /api/auth/2fa/setup first.");

        var secretBytes = Base32Encoding.ToBytes(pendingSecret);
        var totp = new Totp(secretBytes, step: 30);
        if (!totp.VerifyTotp(code.Trim().Replace(" ", ""), out _, new VerificationWindow(1, 1)))
        {
            _logger.LogWarning("Invalid 2FA code during enable for user {UserId}", userId);
            return false;
        }

        var protector = _dataProtection.CreateProtector("Ezofis.Totp");
        var encrypted = protector.Protect(Convert.ToBase64String(secretBytes));
        user.EnableTwoFactor(encrypted);
        _userRepository.Update(user);
        await SaveAsync(cancellationToken);

        _cache.Remove(SetupCacheKeyPrefix + userId);
        _logger.LogInformation("2FA enabled for user {UserId}", userId);
        return true;
    }

    public async Task<bool> DisableAsync(string code, CancellationToken cancellationToken = default)
    {
        var (_, user) = await GetCurrentUserAsync(cancellationToken);
        if (user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        if (!user.TwoFactorAuthentication)
            return true;

        var verified = user.UsesSmsTwoFactor
            ? TryConsumeCode(SmsCodeCacheKeyPrefix, user.Id.ToString(), code)
            : user.UsesEmailTwoFactor
            ? TryConsumeEmailCode(user.Id.ToString(), code)
            : await VerifyAsync(user.Id.ToString(), code, cancellationToken);
        if (!verified)
        {
            _logger.LogWarning("Invalid 2FA code during disable for user {UserId}", user.Id);
            return false;
        }

        user.DisableTwoFactor();
        _userRepository.Update(user);
        await SaveAsync(cancellationToken);
        _logger.LogInformation("2FA disabled for user {UserId}", user.Id);
        return true;
    }

    public async Task<EmailCodeResult> SendEmailCodeAsync(CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        var key = EmailCodeCacheKeyPrefix + userId;
        if (_cache.TryGetValue<PendingEmailCode>(key, out var pending) && pending != null)
        {
            var wait = pending.SentAtUtc + EmailCodeResendWait - DateTime.UtcNow;
            if (wait > TimeSpan.Zero)
                return new EmailCodeResult(false, (int)Math.Ceiling(wait.TotalSeconds));
        }

        var code = await _loginEmailOtp.SendLoginOtpAsync(
            user.Email,
            user.DisplayName,
            cancellationToken,
            "Here is your EZOFIS code to change two-factor sign in:");
        _cache.Set(key, new PendingEmailCode(code, DateTime.UtcNow), EmailCodeExpiry);
        return new EmailCodeResult(true);
    }

    public async Task<bool> EnableEmailAsync(string code, CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        if (!TryConsumeEmailCode(userId, code))
        {
            _logger.LogWarning("Invalid email 2FA code during enable for user {UserId}", userId);
            return false;
        }

        user.EnableEmailTwoFactor();
        _userRepository.Update(user);
        await SaveAsync(cancellationToken);
        _logger.LogInformation("Email 2FA enabled for user {UserId}", userId);
        return true;
    }

    public async Task<SmsCodeResult> SendSmsCodeAsync(CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        var key = SmsCodeCacheKeyPrefix + userId;
        if (_cache.TryGetValue<PendingEmailCode>(key, out var pending) && pending != null)
        {
            var wait = pending.SentAtUtc + EmailCodeResendWait - DateTime.UtcNow;
            if (wait > TimeSpan.Zero)
                return new SmsCodeResult(false, null, (int)Math.Ceiling(wait.TotalSeconds));
        }

        var sms = _services.GetRequiredService<ILoginSmsOtpService>();
        var code = await sms.SendCodeAsync(user, "two-factor sign in", cancellationToken);
        _cache.Set(key, new PendingEmailCode(code, DateTime.UtcNow), EmailCodeExpiry);
        return new SmsCodeResult(true, LoginSmsOtpService.Mask(sms.PhoneOf(user)!));
    }

    public async Task<bool> EnableSmsAsync(string code, CancellationToken cancellationToken = default)
    {
        var (userId, user) = await GetCurrentUserAsync(cancellationToken);
        if (userId == null || user == null)
            throw new UnauthorizedAccessException("User not authenticated.");

        if (!TryConsumeCode(SmsCodeCacheKeyPrefix, userId, code))
        {
            _logger.LogWarning("Invalid SMS 2FA code during enable for user {UserId}", userId);
            return false;
        }

        user.EnableSmsTwoFactor();
        _userRepository.Update(user);
        await SaveAsync(cancellationToken);
        _logger.LogInformation("SMS 2FA enabled for user {UserId}", userId);
        return true;
    }

    /// <summary>Checks the emailed code; a matching code works once.</summary>
    private bool TryConsumeEmailCode(string userId, string code) =>
        TryConsumeCode(EmailCodeCacheKeyPrefix, userId, code);

    /// <summary>Checks a code that was emailed or texted; a matching code works once.</summary>
    private bool TryConsumeCode(string prefix, string userId, string code)
    {
        var key = prefix + userId;
        if (!_cache.TryGetValue<PendingEmailCode>(key, out var pending) || pending == null)
            return false;
        var given = code.Trim().Replace(" ", "");
        if (!CryptographicOperations.FixedTimeEquals(
                System.Text.Encoding.UTF8.GetBytes(pending.Code),
                System.Text.Encoding.UTF8.GetBytes(given)))
            return false;
        _cache.Remove(key);
        return true;
    }

    private sealed record PendingEmailCode(string Code, DateTime SentAtUtc);

    /// <summary>Saves the user change. Resolved here, not in the constructor: the unit of work needs the request's tenant
    /// database, and this service is also created at startup and on anonymous routes.</summary>
    private Task SaveAsync(CancellationToken cancellationToken) =>
        _services.GetRequiredService<IUnitOfWork>().SaveChangesAsync(cancellationToken);

    public async Task<bool> VerifyAsync(string userId, string code, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(userId) || string.IsNullOrEmpty(code))
            return false;

        var user = await _userRepository.GetByIdAsync(Guid.Parse(userId), cancellationToken);
        if (user == null || string.IsNullOrEmpty(user.TotpSecretEncrypted))
            return false;

        var protector = _dataProtection.CreateProtector("Ezofis.Totp");
        string decrypted;
        try
        {
            decrypted = protector.Unprotect(user.TotpSecretEncrypted);
        }
        catch (CryptographicException ex)
        {
            // Saved with an encryption key this server no longer has: the secret is lost for good.
            // Clear it so the next sign-in links the authenticator app again with a new QR code.
            _logger.LogWarning(ex, "Authenticator secret for user {UserId} cannot be read; it was reset so the app can be linked again", user.Id);
            user.ResetAuthenticatorSecret();
            _userRepository.Update(user);
            await SaveAsync(cancellationToken);
            throw new UnauthorizedAccessException(AuthenticatorResetMessage);
        }
        var secretBytes = Convert.FromBase64String(decrypted);
        var totp = new Totp(secretBytes, step: 30);
        return totp.VerifyTotp(code.Trim().Replace(" ", ""), out _, new VerificationWindow(1, 1));
    }

    private async Task<(string? UserId, User? User)> GetCurrentUserAsync(CancellationToken cancellationToken)
    {
        var tenantId = _tenantContext.TenantId;
        if (tenantId == null)
            return (null, null);

        var httpContext = _httpContextAccessor.HttpContext;
        var email = httpContext?.User?.FindFirst("email")?.Value
            ?? httpContext?.User?.FindFirst("preferred_username")?.Value
            ?? httpContext?.User?.FindFirst("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress")?.Value
            ?? httpContext?.User?.FindFirst("sub")?.Value;

        if (string.IsNullOrEmpty(email))
            return (null, null);

        var user = await _userRepository.GetByEmailAsync(email.Trim(), cancellationToken);
        if (user == null)
            return (null, null);

        return (user.Id.ToString(), user);
    }
}
