using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Caching.Distributed;

namespace SaaSApp.Api.Services.Forms;

/// <summary>A person who signed in on a shared form. They are not an EZOFIS user.</summary>
public sealed record FormVisitor(string Email, string Method);

/// <summary>Too many codes asked for, or too many wrong codes.</summary>
public sealed class FormVisitorLockedException() : Exception("Too many attempts. Try again in a few minutes.");

/// <summary>
/// Sign-in on a form's shared link: Google, Microsoft, or a code sent by email. The result is a pass for this one form
/// (signed and time limited). It is not an access token, and no user is created.
/// </summary>
public interface IFormVisitorSignIn
{
    Task SendCodeAsync(Guid tenantId, string formId, string email, CancellationToken cancellationToken = default);

    /// <summary>The pass, or <see cref="UnauthorizedAccessException"/> when the code is wrong or too old.</summary>
    Task<string> VerifyCodeAsync(Guid tenantId, string formId, string email, string code, CancellationToken cancellationToken = default);

    /// <summary>The pass, once Google or Microsoft confirms the email.</summary>
    Task<string> VerifySocialAsync(Guid tenantId, string formId, string provider, string email, SocialProof? proof, CancellationToken cancellationToken = default);

    /// <summary>Who the pass belongs to; null when it is missing, too old, or for another form.</summary>
    FormVisitor? Read(Guid tenantId, string formId, string? pass);
}

public sealed class FormVisitorSignIn(
    ILoginEmailOtpService mail,
    ISocialTokenVerifier social,
    IDistributedCache cache,
    IDataProtectionProvider protection) : IFormVisitorSignIn
{
    public const string EmailCode = "Email code";
    private const int MaxWrongCodes = 5;
    private const int MaxCodesSent = 5;
    private const string WrongCode = "This code is wrong or too old. Check it, or ask for a new one.";
    private static readonly TimeSpan CodeLifetime = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan LockWindow = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan PassLifetime = TimeSpan.FromHours(8);

    private readonly ITimeLimitedDataProtector _protector =
        protection.CreateProtector("ezofis.form-link.visitor.v1").ToTimeLimitedDataProtector();

    public async Task SendCodeAsync(Guid tenantId, string formId, string email, CancellationToken cancellationToken = default)
    {
        var address = NormalizeEmail(email);
        await CountAsync(Key("sent", tenantId, formId, address), MaxCodesSent, cancellationToken);
        var code = await mail.SendLoginOtpAsync(address, null, cancellationToken, "Here is your code to open the form:");
        await cache.SetStringAsync(
            Key("code", tenantId, formId, address),
            Hash(code),
            new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = CodeLifetime },
            cancellationToken);
    }

    public async Task<string> VerifyCodeAsync(Guid tenantId, string formId, string email, string code, CancellationToken cancellationToken = default)
    {
        var address = NormalizeEmail(email);
        var triesKey = Key("tries", tenantId, formId, address);
        await CountAsync(triesKey, MaxWrongCodes, cancellationToken);
        var codeKey = Key("code", tenantId, formId, address);
        var saved = await cache.GetStringAsync(codeKey, cancellationToken);
        if (saved == null || !CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(saved), Encoding.UTF8.GetBytes(Hash(code?.Trim() ?? string.Empty))))
            throw new UnauthorizedAccessException(WrongCode);

        // One use only.
        await cache.RemoveAsync(codeKey, cancellationToken);
        await cache.RemoveAsync(triesKey, cancellationToken);
        return Issue(tenantId, formId, new FormVisitor(address, EmailCode));
    }

    public async Task<string> VerifySocialAsync(
        Guid tenantId, string formId, string provider, string email, SocialProof? proof, CancellationToken cancellationToken = default)
    {
        var method = provider?.Trim().ToLowerInvariant() switch
        {
            "google" => "Google",
            "microsoft" => "Microsoft",
            _ => throw new ArgumentException("Sign in with Google or Microsoft, or use a code."),
        };
        var address = NormalizeEmail(email);
        await social.VerifyAsync(method, address, proof, cancellationToken);
        return Issue(tenantId, formId, new FormVisitor(address, method));
    }

    public FormVisitor? Read(Guid tenantId, string formId, string? pass)
    {
        if (string.IsNullOrWhiteSpace(pass))
            return null;
        try
        {
            var content = JsonSerializer.Deserialize<Pass>(_protector.Unprotect(pass));
            return content != null && content.TenantId == tenantId && string.Equals(content.FormId, formId, StringComparison.OrdinalIgnoreCase)
                ? new FormVisitor(content.Email, content.Method)
                : null;
        }
        catch (Exception ex) when (ex is CryptographicException or JsonException or FormatException)
        {
            return null;
        }
    }

    private string Issue(Guid tenantId, string formId, FormVisitor visitor) =>
        _protector.Protect(JsonSerializer.Serialize(new Pass(tenantId, formId, visitor.Email, visitor.Method)), PassLifetime);

    private async Task CountAsync(string key, int max, CancellationToken cancellationToken)
    {
        _ = int.TryParse(await cache.GetStringAsync(key, cancellationToken), out var count);
        if (count >= max)
            throw new FormVisitorLockedException();
        await cache.SetStringAsync(
            key, (count + 1).ToString(), new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = LockWindow }, cancellationToken);
    }

    private static string NormalizeEmail(string? email) =>
        MailAddress.TryCreate(email?.Trim(), out var address) && address.Address.Equals(email!.Trim(), StringComparison.OrdinalIgnoreCase)
            ? address.Address.ToLowerInvariant()
            : throw new ArgumentException("Enter a valid email address.");

    private static string Key(string kind, Guid tenantId, string formId, string email) =>
        $"form-link:{kind}:{tenantId:N}:{formId.ToLowerInvariant()}:{email}";

    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private sealed record Pass(Guid TenantId, string FormId, string Email, string Method);
}
