using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;

namespace SaaSApp.Security;

/// <summary>
/// Who counts as EZOFIS platform staff. Staff are tenant admins of a dedicated EZOFIS staff tenant: the check is on
/// <b>which tenant the token was issued for</b> (the API sets <c>tid</c> itself when a user signs in), never on a role
/// name, because customers can create their own roles with any name. Empty means nobody is staff: platform routes
/// are unavailable until a staff tenant is configured.
/// </summary>
public sealed class PlatformStaffOptions
{
    public const string SectionName = "PlatformStaff";

    /// <summary>EZOFIS staff tenant ids. Set as <c>PlatformStaff__TenantIds__0</c>, <c>__1</c>, ...</summary>
    public List<string> TenantIds { get; set; } = new();

    /// <summary>Only tokens this API issued itself count. Tokens from an external provider never do.</summary>
    public string Issuer { get; set; } = "Ezofis";
}

public sealed class PlatformStaffRequirement : IAuthorizationRequirement
{
}

public sealed class PlatformStaffHandler : AuthorizationHandler<PlatformStaffRequirement>
{
    private static readonly string[] AdminRoles = { "Admin", "Administrator", "TenantAdmin" };

    private readonly PlatformStaffOptions _options;

    public PlatformStaffHandler(IOptions<PlatformStaffOptions> options) => _options = options.Value;

    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PlatformStaffRequirement requirement)
    {
        if (IsPlatformStaff(context.User, _options))
            context.Succeed(requirement);
        return Task.CompletedTask;
    }

    /// <summary>The whole rule, public so it can be tested directly.</summary>
    public static bool IsPlatformStaff(ClaimsPrincipal user, PlatformStaffOptions options)
    {
        if (user.Identity?.IsAuthenticated != true)
            return false;

        // The AI service's service tokens are never staff.
        if (user.HasClaim("svc", "agents"))
            return false;

        // Only tokens this API signed itself (the Entra and Auth0 tokens have other issuers).
        if (!string.Equals(user.FindFirst("iss")?.Value, options.Issuer, StringComparison.Ordinal))
            return false;

        var isAdmin = user.Claims.Any(c =>
            (c.Type == "role" || c.Type == ClaimTypes.Role)
            && AdminRoles.Contains(c.Value, StringComparer.OrdinalIgnoreCase));
        if (!isAdmin)
            return false;

        // The token must be for an EZOFIS staff tenant.
        if (!Guid.TryParse(user.FindFirst("tid")?.Value, out var tenant))
            return false;
        return options.TenantIds.Any(id => Guid.TryParse(id?.Trim(), out var staff) && staff == tenant);
    }
}
