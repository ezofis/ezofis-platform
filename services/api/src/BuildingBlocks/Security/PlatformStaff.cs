using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace SaaSApp.Security;

/// <summary>
/// Who counts as EZOFIS platform staff. Two ways, both only for tokens this API issued itself:
/// <list type="bullet">
/// <item><b>Named people</b> (<see cref="Emails"/>): the token's email is on the list, whatever tenant they signed in to. No admin role needed.</item>
/// <item><b>Staff tenant</b> (<see cref="TenantIds"/>): a tenant admin of a configured EZOFIS staff tenant. Kept so existing setups keep working.</item>
/// </list>
/// Never decided by a role name (customers can create roles with any name). Both lists empty means nobody is staff:
/// platform routes are unavailable until one is configured.
/// </summary>
public sealed class PlatformStaffOptions
{
    public const string SectionName = "PlatformStaff";

    /// <summary>EZOFIS staff tenant ids. Set as <c>PlatformStaff__TenantIds__0</c>, <c>__1</c>, ...</summary>
    public List<string> TenantIds { get; set; } = new();

    /// <summary>
    /// Named EZOFIS staff, by exact email (case-insensitive; never a domain or wildcard). Set as <c>PlatformStaff__Emails__0</c>, <c>__1</c>, ...
    /// </summary>
    public List<string> Emails { get; set; } = new();

    /// <summary>Only tokens this API issued itself count. Tokens from an external provider never do.</summary>
    public string Issuer { get; set; } = "Ezofis";

    /// <summary>
    /// When true, staff (by email and by staff tenant) must have signed in with two-step verification: the token needs the
    /// <c>amr</c> claim value <c>mfa</c> (see <see cref="AuthenticationMethods"/>). Default false so nothing locks out on deploy.
    /// An account without two-step verification cannot be staff while this is on.
    /// </summary>
    public bool RequireTwoFactor { get; set; }
}

/// <summary>How a caller qualified as platform staff (None = not staff).</summary>
public enum PlatformStaffAccess
{
    None = 0,
    TenantAdmin = 1,
    Email = 2,

    /// <summary>Would qualify, but <see cref="PlatformStaffOptions.RequireTwoFactor"/> is on and the token has no two-step sign-in. Not staff.</summary>
    TwoFactorRequired = 3,
}

public sealed class PlatformStaffRequirement : IAuthorizationRequirement
{
}

public sealed class PlatformStaffHandler : AuthorizationHandler<PlatformStaffRequirement>
{
    /// <summary><c>HttpContext.Items</c> key set when a caller was refused only for lacking two-step sign-in.</summary>
    public const string TwoFactorRequiredItem = "PlatformStaff.TwoFactorRequired";

    public const string TwoFactorRequiredMessage = "Platform staff access needs two-step verification. Sign in again with two-step verification.";

    private static readonly string[] AdminRoles = { "Admin", "Administrator", "TenantAdmin" };

    private readonly PlatformStaffOptions _options;
    private readonly ILogger<PlatformStaffHandler> _logger;

    public PlatformStaffHandler(IOptions<PlatformStaffOptions> options, ILogger<PlatformStaffHandler> logger)
    {
        _options = options.Value;
        _logger = logger;
    }

    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PlatformStaffRequirement requirement)
    {
        var access = Evaluate(context.User, _options);
        if (access == PlatformStaffAccess.TwoFactorRequired)
        {
            // Lets the result handler answer with a plain message instead of a bare 403.
            if (context.Resource is HttpContext blocked)
                blocked.Items[TwoFactorRequiredItem] = true;
            return Task.CompletedTask;
        }
        if (access != PlatformStaffAccess.None)
        {
            context.Succeed(requirement);
            if (access == PlatformStaffAccess.Email)
            {
                // Audit line for the named-person path: who and which route. No token, no claims dump.
                var http = context.Resource as HttpContext;
                _logger.LogInformation(
                    "Platform staff access authorised by email list: {StaffEmail} {Method} {Route}",
                    EmailsOf(context.User).FirstOrDefault(), http?.Request.Method, http?.Request.Path.Value);
            }
        }
        return Task.CompletedTask;
    }

    /// <summary>The whole rule, public so it can be tested directly.</summary>
    public static bool IsPlatformStaff(ClaimsPrincipal user, PlatformStaffOptions options) =>
        Evaluate(user, options) is PlatformStaffAccess.TenantAdmin or PlatformStaffAccess.Email;

    /// <summary>The whole rule, with the way the caller qualified.</summary>
    public static PlatformStaffAccess Evaluate(ClaimsPrincipal user, PlatformStaffOptions options)
    {
        if (user.Identity?.IsAuthenticated != true)
            return PlatformStaffAccess.None;

        // The AI service's service tokens are never staff.
        if (user.HasClaim("svc", "agents"))
            return PlatformStaffAccess.None;

        // Only tokens this API signed itself (the Entra and Auth0 tokens have other issuers).
        if (!string.Equals(user.FindFirst("iss")?.Value, options.Issuer, StringComparison.Ordinal))
            return PlatformStaffAccess.None;

        var access = IsStaffTenantAdmin(user, options)
            ? PlatformStaffAccess.TenantAdmin
            : IsListedEmail(user, options) ? PlatformStaffAccess.Email : PlatformStaffAccess.None;

        // Two-step sign-in is required for both ways in when the setting is on.
        if (access != PlatformStaffAccess.None && options.RequireTwoFactor && !AuthenticationMethods.HasSecondStep(user))
            return PlatformStaffAccess.TwoFactorRequired;

        return access;
    }

    private static bool IsStaffTenantAdmin(ClaimsPrincipal user, PlatformStaffOptions options)
    {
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

    /// <summary>
    /// The email in the token (the API puts it there itself) is exactly on the list. The tenant and the role do not matter.
    /// If a token somehow carries more than one email, every one of them must be listed.
    /// </summary>
    private static bool IsListedEmail(ClaimsPrincipal user, PlatformStaffOptions options)
    {
        var listed = options.Emails
            .Where(e => !string.IsNullOrWhiteSpace(e))
            .Select(e => e.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (listed.Count == 0)
            return false;

        var emails = EmailsOf(user).ToList();
        return emails.Count > 0 && emails.All(listed.Contains);
    }

    private static IEnumerable<string> EmailsOf(ClaimsPrincipal user) =>
        user.Claims
            .Where(c => c.Type == "email" || c.Type == ClaimTypes.Email)
            .Select(c => c.Value?.Trim() ?? string.Empty)
            .Distinct(StringComparer.OrdinalIgnoreCase);
}

/// <summary>
/// Answers a refusal caused only by missing two-step sign-in with a plain 403 message (so the staff console and
/// <c>GET api/admin/staff/me</c> can say why). Every other outcome goes to the default handler.
/// </summary>
public sealed class PlatformStaffResultHandler : IAuthorizationMiddlewareResultHandler
{
    private readonly AuthorizationMiddlewareResultHandler _default = new();

    public async Task HandleAsync(RequestDelegate next, HttpContext context, AuthorizationPolicy policy, PolicyAuthorizationResult authorizeResult)
    {
        if (authorizeResult.Forbidden && context.Items.ContainsKey(PlatformStaffHandler.TwoFactorRequiredItem))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            context.Response.ContentType = "application/json";
            await context.Response.WriteAsync(System.Text.Json.JsonSerializer.Serialize(new
            {
                error = PlatformStaffHandler.TwoFactorRequiredMessage,
                reason = "two_factor_required",
            }));
            return;
        }

        await _default.HandleAsync(next, context, policy, authorizeResult);
    }
}
