using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;

namespace SaaSApp.Api.Services.RefreshTokens;

/// <summary>One stored refresh token. Only the SHA-256 hash of the token is kept, never the token itself.</summary>
public sealed record RefreshTokenRecord(
    Guid Id,
    Guid TenantId,
    Guid UserId,
    string TokenHash,
    Guid FamilyId,
    DateTime FamilyCreatedAtUtc,
    DateTime CreatedAtUtc,
    DateTime ExpiresAtUtc,
    DateTime? LastUsedAtUtc,
    DateTime? RevokedAtUtc,
    Guid? ReplacedById,
    string? LoggedFrom,
    string? UserAgent,
    string? IpAddress,
    string? Amr = null);

public interface IRefreshTokenStore
{
    Task InsertAsync(RefreshTokenRecord token, CancellationToken cancellationToken);

    Task<RefreshTokenRecord?> FindByHashAsync(Guid tenantId, string tokenHash, CancellationToken cancellationToken);

    /// <summary>
    /// Marks an active token as used and replaced by <paramref name="replacedById"/>. Returns false when the token was
    /// no longer active (another request rotated or revoked it first).
    /// </summary>
    Task<bool> MarkRotatedAsync(Guid id, Guid replacedById, DateTime nowUtc, CancellationToken cancellationToken);

    Task RevokeAsync(Guid id, DateTime nowUtc, CancellationToken cancellationToken);

    Task RevokeFamilyAsync(Guid tenantId, Guid familyId, DateTime nowUtc, CancellationToken cancellationToken);
}

/// <summary>A new refresh token to hand to the client once.</summary>
public sealed record IssuedRefreshToken(string Token, int ExpiresInSeconds);

/// <summary>Result of presenting a refresh token: the user it belongs to and its replacement, or why it was refused.</summary>
public sealed record RefreshRotation(Guid UserId, IssuedRefreshToken Next, IReadOnlyList<string>? Amr = null);

public interface IRefreshTokenService
{
    bool Enabled { get; }

    /// <summary>A new token chain for a sign-in, or null when refresh tokens are off or the sign-in is not from the mobile app.</summary>
    /// <param name="amr">How the sign-in was done (see <see cref="SaaSApp.Security.AuthenticationMethods"/>); kept with the chain so every refresh carries the same, never more.</param>
    Task<IssuedRefreshToken?> IssueForSignInAsync(Guid tenantId, Guid userId, string? loggedFrom, string? userAgent, string? ipAddress, CancellationToken cancellationToken, IReadOnlyList<string>? amr = null);

    /// <summary>
    /// Swaps a refresh token for a new one (rotation). Returns null when the token is unknown, expired, revoked or
    /// past the absolute limit. A token that was already rotated (outside the grace period) revokes its whole chain.
    /// </summary>
    Task<RefreshRotation?> RotateAsync(Guid tenantId, string token, string? userAgent, string? ipAddress, CancellationToken cancellationToken);

    /// <summary>Ends a chain on sign-out. Unknown tokens are ignored.</summary>
    Task RevokeAsync(Guid tenantId, string token, CancellationToken cancellationToken);

    /// <summary>Ends the chain a token belongs to (used when the user behind it can no longer sign in).</summary>
    Task RevokeChainAsync(Guid tenantId, string token, CancellationToken cancellationToken);
}

public sealed class RefreshTokenService : IRefreshTokenService
{
    public const string MobileClient = "MOBILE";
    private const int TokenBytes = 32;

    private readonly IRefreshTokenStore _store;
    private readonly RefreshTokenOptions _options;
    private readonly TimeProvider _clock;

    public RefreshTokenService(IRefreshTokenStore store, IOptions<RefreshTokenOptions> options, TimeProvider clock)
    {
        _store = store;
        _options = options.Value;
        _clock = clock;
    }

    public bool Enabled => _options.Enabled;

    public async Task<IssuedRefreshToken?> IssueForSignInAsync(
        Guid tenantId, Guid userId, string? loggedFrom, string? userAgent, string? ipAddress, CancellationToken cancellationToken,
        IReadOnlyList<string>? amr = null)
    {
        if (!_options.Enabled || !IsMobile(loggedFrom))
            return null;

        var now = Now();
        var (record, token) = NewRecord(tenantId, userId, Guid.NewGuid(), now, now, MobileClient, userAgent, ipAddress, SaaSApp.Security.AuthenticationMethods.Serialize(amr));
        await _store.InsertAsync(record, cancellationToken);
        return Issued(token, record, now);
    }

    public async Task<RefreshRotation?> RotateAsync(
        Guid tenantId, string token, string? userAgent, string? ipAddress, CancellationToken cancellationToken)
    {
        if (!_options.Enabled || string.IsNullOrWhiteSpace(token))
            return null;

        var current = await _store.FindByHashAsync(tenantId, Hash(token), cancellationToken);
        if (current is null || current.TenantId != tenantId)
            return null;

        var now = Now();
        if (current.RevokedAtUtc is { } revokedAt)
        {
            // Presented again after it was replaced: someone else may hold a copy. Revoke the whole chain, unless it
            // was replaced a moment ago (the same app retrying a request it already sent).
            var withinGrace = current.ReplacedById is not null && now - revokedAt <= TimeSpan.FromSeconds(Math.Max(0, _options.ReuseGraceSeconds));
            if (!withinGrace)
                await _store.RevokeFamilyAsync(tenantId, current.FamilyId, now, cancellationToken);
            return null;
        }

        if (current.ExpiresAtUtc <= now || current.FamilyCreatedAtUtc.AddDays(_options.AbsoluteDays) <= now)
        {
            await _store.RevokeAsync(current.Id, now, cancellationToken);
            return null;
        }

        var (next, nextToken) = NewRecord(tenantId, current.UserId, current.FamilyId, current.FamilyCreatedAtUtc, now, current.LoggedFrom, userAgent, ipAddress, current.Amr);
        await _store.InsertAsync(next, cancellationToken);
        if (!await _store.MarkRotatedAsync(current.Id, next.Id, now, cancellationToken))
        {
            // Lost a race with another request presenting the same token: keep neither new token.
            await _store.RevokeAsync(next.Id, now, cancellationToken);
            return null;
        }

        return new RefreshRotation(current.UserId, Issued(nextToken, next, now), SaaSApp.Security.AuthenticationMethods.Parse(current.Amr));
    }

    public async Task RevokeAsync(Guid tenantId, string token, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(token))
            return;

        var current = await _store.FindByHashAsync(tenantId, Hash(token), cancellationToken);
        if (current is null || current.TenantId != tenantId)
            return;

        // Sign-out ends the whole chain, so an older copy of the token can't be used either.
        await _store.RevokeFamilyAsync(tenantId, current.FamilyId, Now(), cancellationToken);
    }

    public Task RevokeChainAsync(Guid tenantId, string token, CancellationToken cancellationToken) =>
        RevokeAsync(tenantId, token, cancellationToken);

    /// <summary>SHA-256 of the token, lower-case hex. The stored form.</summary>
    public static string Hash(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token.Trim()))).ToLowerInvariant();

    public static bool IsMobile(string? loggedFrom) =>
        string.Equals(loggedFrom?.Trim(), MobileClient, StringComparison.OrdinalIgnoreCase);

    private DateTime Now() => _clock.GetUtcNow().UtcDateTime;

    private (RefreshTokenRecord Record, string Token) NewRecord(
        Guid tenantId, Guid userId, Guid familyId, DateTime familyCreatedAtUtc, DateTime now, string? loggedFrom, string? userAgent, string? ipAddress, string? amr)
    {
        var token = Base64Url(RandomNumberGenerator.GetBytes(TokenBytes));
        var sliding = now.AddDays(Math.Max(1, _options.SlidingDays));
        var absolute = familyCreatedAtUtc.AddDays(Math.Max(1, _options.AbsoluteDays));
        var record = new RefreshTokenRecord(
            Guid.NewGuid(), tenantId, userId, Hash(token), familyId, familyCreatedAtUtc, now,
            sliding < absolute ? sliding : absolute,
            LastUsedAtUtc: null, RevokedAtUtc: null, ReplacedById: null,
            loggedFrom, Truncate(userAgent, 512), Truncate(ipAddress, 64), amr);
        return (record, token);
    }

    private static IssuedRefreshToken Issued(string token, RefreshTokenRecord record, DateTime now) =>
        new(token, (int)Math.Max(0, (record.ExpiresAtUtc - now).TotalSeconds));

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static string? Truncate(string? value, int max) =>
        string.IsNullOrEmpty(value) || value.Length <= max ? value : value[..max];
}
