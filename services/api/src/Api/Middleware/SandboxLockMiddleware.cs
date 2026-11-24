using SaaSApp.Api.Services.Sandbox;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Trial ended without Upgrade: the trial App is view only. Reads (GET/HEAD) still work ("See what you built");
/// writes return 423 SANDBOX_LOCKED, except auth, sandbox (extend), license (upgrade / apply key) and /api/me.
/// </summary>
public sealed class SandboxLockMiddleware(RequestDelegate next)
{
    private static readonly string[] AllowedPrefixes = ["/api/auth", "/api/sandbox", "/api/me", "/api/signup", "/api/admin", "/api/license", "/hangfire"];
    // List/search endpoints that read via POST (e.g. POST /api/workflow/all).
    private static readonly string[] ReadPostSuffixes = ["/all", "/list", "/search", "/browse", "/filter", "/count", "/counts", "/summary"];

    public async Task InvokeAsync(HttpContext context, ITenantProvider tenantProvider, SandboxService sandbox)
    {
        var method = context.Request.Method;
        var path = context.Request.Path.Value ?? "";
        if (HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method)
            || AllowedPrefixes.Any(p => path.StartsWith(p, StringComparison.OrdinalIgnoreCase))
            || (HttpMethods.IsPost(method) && ReadPostSuffixes.Any(s => path.TrimEnd('/').EndsWith(s, StringComparison.OrdinalIgnoreCase)))
            || tenantProvider.GetTenantId() is not { } tenantId
            || !await sandbox.IsLockedAsync(tenantId, context.RequestAborted))
        {
            await next(context);
            return;
        }

        context.Response.StatusCode = StatusCodes.Status423Locked;
        await context.Response.WriteAsJsonAsync(new
        {
            error = "Your trial has ended. EZOFIS is view only until you upgrade.",
            code = "SANDBOX_LOCKED"
        });
    }
}
