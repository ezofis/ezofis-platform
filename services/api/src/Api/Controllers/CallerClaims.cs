using System.Security.Claims;

namespace SaaSApp.Api.Controllers;

/// <summary>Who is calling, from the sign-in claims.</summary>
public static class CallerClaims
{
    public static Guid? CallerUserId(this ClaimsPrincipal user)
    {
        var sub = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub") ?? user.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }

    /// <summary>A portal visitor (ExternalUser).</summary>
    public static bool IsPortalGuest(this ClaimsPrincipal user) =>
        user.Claims.Any(c => (c.Type == ClaimTypes.Role || c.Type == "role")
                             && string.Equals(c.Value, "ExternalUser", StringComparison.OrdinalIgnoreCase));
}
