using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using SaaSApp.Catalog;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Resolves the current tenant's connection string from the catalog and sets it on ITenantConnectionProvider.
/// Must run after UseAuthentication so JWT (and thus TenantId) is available.
/// </summary>
public sealed class TenantConnectionMiddleware
{
    public const string OtherOrganizationError =
        "Your sign-in is for a different organization. Sign in to that organization to use it.";

    private readonly RequestDelegate _next;

    public TenantConnectionMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public async Task InvokeAsync(
        HttpContext context,
        ITenantProvider tenantProvider,
        ITenantConnectionStringResolver resolver,
        ITenantConnectionProvider connectionProvider)
    {
        // OTP before signup: no tenant DB yet; catalog-only (ignore X-Tenant-Id / JWT tid).
        if (TenantSignupOtpPathHelper.Matches(context))
        {
            await _next(context);
            return;
        }

        var tenantId = tenantProvider.GetTenantId();

        // A token is only good for the organization it was issued for. X-Tenant-Id (a GUID or an email) picks the
        // organization for signed-out calls; it can never move a signed-in caller to another one. To work in another
        // organization, sign in to it (or use POST /api/sandbox/switch), which issues a token for it.
        if (tenantId is { } requested && IsSignedIn(context.User) && !IsTokenFor(context.User, requested))
        {
            if (RequiresSignIn(context.GetEndpoint()))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(new { error = OtherOrganizationError });
                return;
            }

            // Open endpoint (sign-in, public portal, invite link): treat the call as signed out, so nothing downstream
            // acts for this person inside an organization their token was not issued for.
            context.User = new ClaimsPrincipal(new ClaimsIdentity());
        }

        if (tenantId is null)
        {
            // Auth endpoints require X-Tenant-Id header; fail fast before controller creation (avoids UsersDbContext resolution)
            var path = context.Request.Path.Value ?? "";
            if (path.Equals("/api/auth/ezofis/login", StringComparison.OrdinalIgnoreCase) ||
                path.Equals("/api/auth/2fa/complete", StringComparison.OrdinalIgnoreCase) ||
                path.Equals("/api/auth/social/login", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                await context.Response.WriteAsJsonAsync(new { error = "X-Tenant-Id header is required to select organization." });
                return;
            }
            await _next(context);
            return;
        }

        var connectionString = await resolver.GetConnectionStringAsync(tenantId.Value, context.RequestAborted);

        if (string.IsNullOrEmpty(connectionString))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await context.Response.WriteAsJsonAsync(new { error = "Tenant not found or inactive." });
            return;
        }

        connectionProvider.SetConnectionString(TenantConnectionPool.Apply(connectionString));
        await _next(context);
    }

    private static bool IsSignedIn(ClaimsPrincipal user) => user.Identities.Any(i => i.IsAuthenticated);

    /// <summary>
    /// Every signed-in identity must name this organization in its <c>tid</c> claim. Email is deliberately not used:
    /// any organization admin can create a user with any email address, so it does not prove membership elsewhere.
    /// </summary>
    private static bool IsTokenFor(ClaimsPrincipal user, Guid tenantId) =>
        user.Identities.Where(i => i.IsAuthenticated).All(identity =>
        {
            var claim = identity.FindFirst(HttpTenantProvider.TenantIdClaimType)
                        ?? identity.FindFirst("http://schemas.microsoft.com/identity/claims/tenantid");
            return Guid.TryParse(claim?.Value, out var own) && own == tenantId;
        });

    private static bool RequiresSignIn(Endpoint? endpoint) =>
        endpoint is not null
        && endpoint.Metadata.GetMetadata<IAllowAnonymous>() is null
        && (endpoint.Metadata.GetMetadata<IAuthorizeData>() is not null
            || endpoint.Metadata.GetMetadata<AuthorizationPolicy>() is not null);
}
