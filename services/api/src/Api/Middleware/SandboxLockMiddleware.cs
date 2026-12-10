using SaaSApp.Api.Services.Sandbox;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Trial ended without Upgrade: the trial App is view only. Reads (GET/HEAD) still work ("See what you built");
/// writes return 423 SANDBOX_LOCKED, except auth, sandbox (extend), license (upgrade / apply key), /api/me and the AI
/// assistant (Talk to sales).
/// </summary>
public sealed class SandboxLockMiddleware(RequestDelegate next)
{
    private static readonly string[] AllowedPrefixes = ["/api/auth", "/api/sandbox", "/api/me", "/api/signup", "/api/admin", "/api/license", "/hangfire"];
    // List/search endpoints that read via POST (e.g. POST /api/workflow/all).
    private static readonly string[] ReadPostSuffixes = ["/all", "/list", "/search", "/browse", "/filter", "/count", "/counts", "/summary"];
    // Other POSTs an ended trial may still make: reads with filters in the body whose path ends in no suffix above
    // (the AP dashboard), and the AI assistant, which is where Talk to sales on the Upgrade page goes. The AP dashboard's
    // AI insights (POST .../ap-dashboard/insights) stay blocked on purpose: they refresh on every filter change and use credits.
    private static readonly string[] AllowedPostPaths = ["/api/reports/ap-dashboard", "/api/repositories/assistant/chatbot"];

    /// <summary>POST /api/workflow/subWorkflow/{workflowId}/batch: reads the sub-requests of the inbox rows (ids in the body).</summary>
    private static bool IsSubWorkflowBatchRead(string path)
    {
        var p = path.TrimEnd('/');
        return p.StartsWith("/api/workflow/subWorkflow/", StringComparison.OrdinalIgnoreCase)
            && p.EndsWith("/batch", StringComparison.OrdinalIgnoreCase)
            && p.Count(c => c == '/') == 5;
    }

    public async Task InvokeAsync(HttpContext context, ITenantProvider tenantProvider, SandboxService sandbox)
    {
        var method = context.Request.Method;
        var path = context.Request.Path.Value ?? "";
        if (HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method)
            || AllowedPrefixes.Any(p => path.StartsWith(p, StringComparison.OrdinalIgnoreCase))
            || (HttpMethods.IsPost(method) && ReadPostSuffixes.Any(s => path.TrimEnd('/').EndsWith(s, StringComparison.OrdinalIgnoreCase)))
            || (HttpMethods.IsPost(method) && AllowedPostPaths.Any(p => path.TrimEnd('/').Equals(p, StringComparison.OrdinalIgnoreCase)))
            || (HttpMethods.IsPost(method) && IsSubWorkflowBatchRead(path))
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
