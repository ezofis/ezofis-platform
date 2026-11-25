using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Distributed;

namespace SaaSApp.Api.Services.PasswordReset;

/// <inheritdoc cref="IPasswordResetService"/>
/// <remarks>
/// Codes and reset tokens live only in the distributed cache (Redis, or memory when Redis is off), never in a
/// database. Only hashes are stored. A code allows <see cref="MaxCodeAttempts"/> wrong guesses and then dies, a
/// verified code cannot be used again, and each email may ask for <see cref="MaxRequestsPerWindow"/> codes per
/// <see cref="RequestWindow"/>.
/// </remarks>
public sealed class PasswordResetService : IPasswordResetService
{
    public static readonly TimeSpan CodeLifetime = TimeSpan.FromMinutes(10);
    public static readonly TimeSpan TokenLifetime = TimeSpan.FromMinutes(10);
    public static readonly TimeSpan RequestWindow = TimeSpan.FromMinutes(15);
    public const int MaxCodeAttempts = 5;
    public const int MaxRequestsPerWindow = 3;

    private static readonly Regex EmailShape = new(@"^[^\s@]+@[^\s@]+\.[^\s@]+$", RegexOptions.Compiled);

    private readonly IDistributedCache _cache;
    private readonly IPasswordResetDirectory _directory;
    private readonly IPasswordResetMailer _mailer;
    private readonly TimeProvider _clock;
    private readonly ILogger<PasswordResetService> _logger;

    public PasswordResetService(
        IDistributedCache cache,
        IPasswordResetDirectory directory,
        IPasswordResetMailer mailer,
        TimeProvider clock,
        ILogger<PasswordResetService> logger)
    {
        _cache = cache;
        _directory = directory;
        _mailer = mailer;
        _clock = clock;
        _logger = logger;
    }

    private sealed record CodeEntry(string CodeHash, int Attempts, DateTimeOffset ExpiresAt);

    private sealed record RequestCounter(int Count, DateTimeOffset WindowEndsAt);

    private sealed record TokenEntry(string Email, DateTimeOffset ExpiresAt);

    public async Task RequestCodeAsync(string? email, CancellationToken cancellationToken)
    {
        if (!TryNormalize(email, out var normalized))
            return;

        if (!await TryTakeRequestSlotAsync(normalized, cancellationToken))
        {
            _logger.LogWarning("Password reset: too many code requests for one address; no code sent.");
            return;
        }

        var accounts = await _directory.FindAccountsAsync(normalized, cancellationToken);
        if (accounts.Count == 0)
            return;

        var code = RandomNumberGenerator.GetInt32(100000, 1000000).ToString(CultureInfo.InvariantCulture);
        var expiresAt = _clock.GetUtcNow().Add(CodeLifetime);
        await SetAsync(CodeKey(normalized), new CodeEntry(HashCode(normalized, code), 0, expiresAt), expiresAt, cancellationToken);

        try
        {
            await _mailer.SendCodeAsync(normalized, code, cancellationToken);
        }
        catch (Exception ex)
        {
            // The caller still gets the same answer; the failure is for the operator.
            _logger.LogError(ex, "Password reset: the code email could not be sent.");
            await _cache.RemoveAsync(CodeKey(normalized), cancellationToken);
        }
    }

    public async Task<VerifyResetCodeResult> VerifyCodeAsync(string? email, string? code, CancellationToken cancellationToken)
    {
        var failed = new VerifyResetCodeResult(false, null, Array.Empty<ResetOrganisation>());

        if (!TryNormalize(email, out var normalized) || string.IsNullOrWhiteSpace(code))
            return failed;

        var key = CodeKey(normalized);
        var entry = await GetAsync<CodeEntry>(key, cancellationToken);
        if (entry == null)
            return failed;

        var now = _clock.GetUtcNow();
        if (now >= entry.ExpiresAt || entry.Attempts >= MaxCodeAttempts)
        {
            await _cache.RemoveAsync(key, cancellationToken);
            return failed;
        }

        if (!FixedTimeEquals(entry.CodeHash, HashCode(normalized, code.Trim())))
        {
            var attempts = entry.Attempts + 1;
            if (attempts >= MaxCodeAttempts)
                await _cache.RemoveAsync(key, cancellationToken);
            else
                await SetAsync(key, entry with { Attempts = attempts }, entry.ExpiresAt, cancellationToken);
            return failed;
        }

        // Right code: it is used up now, so it cannot be replayed.
        await _cache.RemoveAsync(key, cancellationToken);

        var organisations = await _directory.FindAccountsAsync(normalized, cancellationToken);
        if (organisations.Count == 0)
            return failed;

        var token = Base64Url(RandomNumberGenerator.GetBytes(32));
        var tokenExpires = now.Add(TokenLifetime);
        await SetAsync(TokenKey(token), new TokenEntry(normalized, tokenExpires), tokenExpires, cancellationToken);

        return new VerifyResetCodeResult(true, token, organisations);
    }

    public async Task<ResetPasswordResult> ResetPasswordAsync(
        string? email,
        string? resetToken,
        Guid tenantId,
        string? newPassword,
        CancellationToken cancellationToken)
    {
        if (!TryNormalize(email, out var normalized) || string.IsNullOrWhiteSpace(resetToken))
            return new ResetPasswordResult(ResetPasswordOutcome.InvalidSession);

        var tokenKey = TokenKey(resetToken.Trim());
        var entry = await GetAsync<TokenEntry>(tokenKey, cancellationToken);
        if (entry == null
            || _clock.GetUtcNow() >= entry.ExpiresAt
            || !string.Equals(entry.Email, normalized, StringComparison.Ordinal))
        {
            return new ResetPasswordResult(ResetPasswordOutcome.InvalidSession);
        }

        var weak = PasswordPolicy.Validate(newPassword);
        if (weak != null)
            return new ResetPasswordResult(ResetPasswordOutcome.WeakPassword, weak);

        var organisations = await _directory.FindAccountsAsync(normalized, cancellationToken);
        if (organisations.All(o => o.TenantId != tenantId))
            return new ResetPasswordResult(ResetPasswordOutcome.AccountNotFound);

        if (!await _directory.SetPasswordAsync(tenantId, normalized, newPassword!, cancellationToken))
            return new ResetPasswordResult(ResetPasswordOutcome.AccountNotFound);

        // One reset per verified code.
        await _cache.RemoveAsync(tokenKey, cancellationToken);
        return new ResetPasswordResult(ResetPasswordOutcome.Success);
    }

    private async Task<bool> TryTakeRequestSlotAsync(string email, CancellationToken cancellationToken)
    {
        var key = RateKey(email);
        var now = _clock.GetUtcNow();
        var counter = await GetAsync<RequestCounter>(key, cancellationToken);

        if (counter == null || now >= counter.WindowEndsAt)
        {
            var windowEnds = now.Add(RequestWindow);
            await SetAsync(key, new RequestCounter(1, windowEnds), windowEnds, cancellationToken);
            return true;
        }

        if (counter.Count >= MaxRequestsPerWindow)
            return false;

        await SetAsync(key, counter with { Count = counter.Count + 1 }, counter.WindowEndsAt, cancellationToken);
        return true;
    }

    private static bool TryNormalize(string? email, out string normalized)
    {
        normalized = string.Empty;
        if (string.IsNullOrWhiteSpace(email))
            return false;

        var value = email.Trim().ToLowerInvariant();
        // A NUL cannot be stored by Postgres, and longer than 254 cannot be a real address.
        if (value.Length > 254 || value.Contains('\0') || !EmailShape.IsMatch(value))
            return false;

        normalized = value;
        return true;
    }

    private static string CodeKey(string email) => "pwreset:code:" + Sha256Hex(email);

    private static string RateKey(string email) => "pwreset:rate:" + Sha256Hex(email);

    private static string TokenKey(string token) => "pwreset:token:" + Sha256Hex(token);

    private static string HashCode(string email, string code) => Sha256Hex(email + "|" + code);

    private static string Sha256Hex(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static bool FixedTimeEquals(string a, string b) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private async Task<T?> GetAsync<T>(string key, CancellationToken cancellationToken) where T : class
    {
        var json = await _cache.GetStringAsync(key, cancellationToken);
        return string.IsNullOrEmpty(json) ? null : JsonSerializer.Deserialize<T>(json);
    }

    private Task SetAsync<T>(string key, T value, DateTimeOffset expiresAt, CancellationToken cancellationToken) =>
        _cache.SetStringAsync(
            key,
            JsonSerializer.Serialize(value),
            new DistributedCacheEntryOptions { AbsoluteExpiration = expiresAt },
            cancellationToken);
}
