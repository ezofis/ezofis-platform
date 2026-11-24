using System.Security.Claims;

namespace SaaSApp.Security;

/// <summary>
/// The <c>amr</c> (authentication methods references, RFC 8176) claim the API puts in the tokens it issues itself, so a
/// token records how the person signed in:
/// <list type="bullet">
/// <item>password login with no second step: <c>pwd</c></item>
/// <item>password login finished with a one-time code (authenticator app or emailed code): <c>pwd</c>, <c>otp</c>, <c>mfa</c></item>
/// <item>any other token this API issues (social sign-in, guest, portal, API key): no <c>amr</c> claim, which never counts as two-step</item>
/// </list>
/// Tokens from Entra ID or Auth0 are not issued by us, are rejected by the platform-staff rule by issuer, and never count.
/// </summary>
public static class AuthenticationMethods
{
    public const string ClaimType = "amr";
    public const string Password = "pwd";
    public const string OneTimeCode = "otp";
    public const string MultiFactor = "mfa";

    public static readonly IReadOnlyList<string> PasswordOnly = new[] { Password };
    public static readonly IReadOnlyList<string> PasswordAndSecondStep = new[] { Password, OneTimeCode, MultiFactor };

    /// <summary>True when the token shows the sign-in finished a second step (<c>mfa</c>).</summary>
    public static bool HasSecondStep(ClaimsPrincipal user) =>
        user.Claims.Any(c => c.Type == ClaimType && string.Equals(c.Value, MultiFactor, StringComparison.Ordinal));

    /// <summary>The stored form (comma separated), or null for none.</summary>
    public static string? Serialize(IEnumerable<string>? methods)
    {
        var known = Known(methods);
        return known.Count == 0 ? null : string.Join(',', known);
    }

    /// <summary>Reads the stored form back. Unknown values are dropped, so a stored value can never grant more than the three known ones.</summary>
    public static IReadOnlyList<string> Parse(string? stored) =>
        string.IsNullOrWhiteSpace(stored) ? Array.Empty<string>() : Known(stored.Split(','));

    private static List<string> Known(IEnumerable<string>? methods) =>
        (methods ?? Array.Empty<string>())
            .Select(m => m?.Trim() ?? string.Empty)
            .Where(m => m is Password or OneTimeCode or MultiFactor)
            .Distinct(StringComparer.Ordinal)
            .ToList();
}
