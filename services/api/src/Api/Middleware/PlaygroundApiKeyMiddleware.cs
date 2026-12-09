using System.Diagnostics;
using Microsoft.AspNetCore.Mvc.Controllers;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Api.Services.OAuth;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Api.Swagger;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Lets the public API endpoints accept a playground key. A request with <c>X-API-Key</c> is checked here, before sign-in:
/// the key must be valid, within its rate limit, aimed at a public endpoint (<c>[PublicApi]</c>), allowed for the HTTP
/// method (read-only keys: GET/HEAD/OPTIONS) and not aimed at a blocked path. The key is then swapped for a normal
/// short-lived EZOFIS token of its owner, so the rest of the pipeline (sign-in, tenant, permissions, token forwarding)
/// treats it like any signed-in request. Each call is written to the playground usage log. Requests without the header
/// are not touched.
/// <para>
/// MCP keys (<c>ezm_…</c>, scope <c>mcp</c> or <c>mcp-read</c>) follow the MCP rules instead of the public-API rules
/// (<see cref="McpKeyRules"/>, design <c>docs/architecture/mcp-server-design.md</c> 4.2): only through the EZOFIS MCP server
/// (attestation), only while the platform and the organization have MCP on and the owner's role has "Use MCP", only on the
/// routes of the MCP route catalogue, with read rules, the organization's toolsets and the MCP limits. Allowed MCP calls
/// carry <see cref="McpCallContext"/> and the <c>Via</c> items for the audit.
/// </para>
/// <para>
/// Keys of a Live App work only once the App is paid; a Sandbox's keys always work (<see cref="IPlaygroundPlanGate"/>).
/// A refused call answers 403 with <c>code: live_needs_plan</c>.
/// </para>
/// <para>
/// An MCP connection made by browser sign-in (OAuth) sends its access token in <c>X-Mcp-Access-Token</c> instead. It is
/// swapped the same way and gets the same MCP rules, attestation included (design 4.6).
/// </para>
/// </summary>
public sealed class PlaygroundApiKeyMiddleware
{
    /// <summary><c>HttpContext.Items</c> key holding the <see cref="PlaygroundKeyPass"/> of a key request.</summary>
    public const string PassItemKey = "PlaygroundKeyPass";

    /// <summary>
    /// Paths a key may never call: sign-in, platform admin, background jobs, Swagger, and the MCP admin routes (so MCP can
    /// never widen its own access).
    /// </summary>
    private static readonly PathString[] BlockedPrefixes =
    [
        new("/api/auth"),
        new("/api/admin"),
        new("/api/Signup"),
        new("/hangfire"),
        new("/swagger"),
        new("/api/mcp/settings"),
        new("/api/mcp/keys"),
        new("/api/mcp/activity"),
        // OAuth: a key or connected app can never register, consent or manage connections.
        new("/api/oauth")
    ];

    /// <summary>The header in which the EZOFIS MCP server passes a connected app's access token.</summary>
    public const string AccessTokenHeader = "X-Mcp-Access-Token";

    private readonly RequestDelegate _next;
    private readonly ILogger<PlaygroundApiKeyMiddleware> _logger;

    public PlaygroundApiKeyMiddleware(RequestDelegate next, ILogger<PlaygroundApiKeyMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    public async Task InvokeAsync(HttpContext context, IPlaygroundKeyGate gate, PlaygroundRateLimiter limiter)
    {
        var headers = context.Request.Headers;
        if (headers.ContainsKey(AccessTokenHeader))
        {
            await InvokeConnectionAsync(context, gate);
            return;
        }

        if (!headers.TryGetValue(PlaygroundApiKeys.HeaderName, out var values) || string.IsNullOrWhiteSpace(values.ToString()))
        {
            await _next(context);
            return;
        }

        var apiKey = values.ToString().Trim();
        // The key never travels further than this middleware (logs, forwarded calls).
        headers.Remove(PlaygroundApiKeys.HeaderName);

        var method = context.Request.Method;
        var path = context.Request.Path;

        if (!string.IsNullOrEmpty(headers.Authorization.ToString()))
        {
            await WriteErrorAsync(context, StatusCodes.Status400BadRequest, "Send either X-API-Key or an Authorization header, not both.");
            return;
        }

        if (IsBlocked(path, method))
        {
            await WriteErrorAsync(context, StatusCodes.Status403Forbidden, "API keys can't be used for this endpoint.");
            return;
        }

        var check = await gate.CheckAsync(apiKey, context.RequestAborted);
        if (check.Pass is not { } pass)
        {
            await WriteErrorAsync(context, StatusCodes.Status401Unauthorized, check.Error ?? "Invalid API key.");
            return;
        }

        if (await RefuseUnpaidLiveAsync(context, gate, pass, method, path, McpKeyRules.ToolName(context.Request)))
            return;

        if (PlaygroundKeyScope.IsMcp(pass.Key.Scope))
        {
            await InvokeMcpAsync(context, gate, pass, method, path, pass.KeyHash);
            return;
        }

        var watch = Stopwatch.StartNew();
        if (!limiter.TryAcquire(pass.KeyHash))
        {
            context.Response.Headers.RetryAfter = "60";
            await WriteErrorAsync(context, StatusCodes.Status429TooManyRequests,
                $"Too many calls. This key may make {limiter.PermitsPerWindow} calls a minute.");
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status429TooManyRequests, watch.ElapsedMilliseconds);
            return;
        }

        if (!IsPublicEndpoint(context.GetEndpoint(), path, method))
        {
            await WriteErrorAsync(context, StatusCodes.Status403Forbidden,
                "This endpoint is not part of the public API, so API keys can't call it.");
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status403Forbidden, watch.ElapsedMilliseconds);
            return;
        }

        if (!PlaygroundKeyScope.Allows(pass.Key.Scope, method) && !PublicApiRoutes.ReadsOnly(method, context.GetEndpoint()))
        {
            await WriteErrorAsync(context, StatusCodes.Status403Forbidden,
                $"This API key is read-only, so it can't call {method} endpoints. Create a read-write key for that.");
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status403Forbidden, watch.ElapsedMilliseconds);
            return;
        }

        headers.Authorization = "Bearer " + pass.AccessToken;
        // The key decides the organization; a different X-Tenant-Id from the caller is replaced.
        headers[HttpTenantProvider.TenantIdHeaderName] = pass.Key.TenantId.ToString();
        context.Items[PassItemKey] = pass;

        try
        {
            await _next(context);
        }
        finally
        {
            _logger.LogDebug("Playground key {KeyId}: {Method} {Path} -> {Status}", pass.Key.Id, method, path, context.Response.StatusCode);
            await gate.RecordUsageAsync(pass, method, path, context.Response.StatusCode, watch.ElapsedMilliseconds);
        }
    }

    private async Task InvokeConnectionAsync(HttpContext context, IPlaygroundKeyGate gate)
    {
        var headers = context.Request.Headers;
        var token = headers[AccessTokenHeader].ToString().Trim();
        // The token never travels further than this middleware.
        headers.Remove(AccessTokenHeader);

        if (!string.IsNullOrEmpty(headers.Authorization.ToString()) || headers.ContainsKey(PlaygroundApiKeys.HeaderName))
        {
            headers.Remove(PlaygroundApiKeys.HeaderName);
            await WriteErrorAsync(context, StatusCodes.Status400BadRequest, "Send one kind of credential, not several.");
            return;
        }

        var method = context.Request.Method;
        var path = context.Request.Path;
        if (IsBlocked(path, method))
        {
            await WriteErrorAsync(context, StatusCodes.Status403Forbidden, "Connected apps can't be used for this endpoint.");
            return;
        }

        var tokens = context.RequestServices.GetRequiredService<IOAuthTokenGate>();
        var check = await tokens.CheckAsync(token, context.RequestAborted);
        if (check.Pass is not { } pass)
        {
            await WriteErrorAsync(context, StatusCodes.Status401Unauthorized, check.Error ?? "Invalid access token.");
            return;
        }

        if (await RefuseUnpaidLiveAsync(context, gate, pass, method, path, McpKeyRules.ToolName(context.Request)))
            return;

        // The MCP server signs with the hash of the token it sends.
        await InvokeMcpAsync(context, gate, pass, method, path, OAuthRules.Hash(token));
    }

    private async Task InvokeMcpAsync(
        HttpContext context, IPlaygroundKeyGate gate, PlaygroundKeyPass pass, string method, PathString path, string attestedHash)
    {
        var watch = Stopwatch.StartNew();
        var headers = context.Request.Headers;
        var tool = McpKeyRules.ToolName(context.Request);
        var rules = context.RequestServices.GetRequiredService<McpKeyRules>();
        var decision = await rules.CheckAsync(context, pass, context.RequestAborted, attestedHash);
        // The attestation is for this API only; it never travels further.
        headers.Remove(McpAttestation.HeaderName);

        if (decision.Call is not { } call)
        {
            if (decision.RetryAfter is not null)
                context.Response.Headers.RetryAfter = decision.RetryAfter;
            context.Response.StatusCode = decision.Status;
            await context.Response.WriteAsJsonAsync(new { error = decision.Error, message = decision.Message }, context.RequestAborted);
            await gate.RecordMcpUsageAsync(pass, method, path, decision.Status, watch.ElapsedMilliseconds, tool, decision.Client);
            return;
        }

        headers.Authorization = "Bearer " + pass.AccessToken;
        headers[HttpTenantProvider.TenantIdHeaderName] = pass.Key.TenantId.ToString();
        context.Items[PassItemKey] = pass;
        context.Items[McpCallContext.ItemKey] = call;
        context.Items[McpCallContext.ViaItem] = McpCallContext.ViaMcp;
        context.Items[McpCallContext.ClientItem] = call.Client;
        context.Items[McpCallContext.KeyHintItem] = call.KeyHint;

        try
        {
            await _next(context);
        }
        finally
        {
            _logger.LogDebug("MCP key {KeyId} ({Client}): {Method} {Path} -> {Status}", pass.Key.Id, call.Client, method, path, context.Response.StatusCode);
            await gate.RecordMcpUsageAsync(pass, method, path, context.Response.StatusCode, watch.ElapsedMilliseconds, call.Tool, call.Client);
        }
    }

    /// <summary>True for paths a key may not call. Creating a key needs a real sign-in, never another key.</summary>
    public static bool IsBlocked(PathString path, string method)
    {
        foreach (var prefix in BlockedPrefixes)
        {
            if (path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase))
                return true;
        }

        return HttpMethods.IsPost(method)
               && path.StartsWithSegments("/api/playground/keys", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// True when a key may call this endpoint: it is marked <see cref="PublicApiAttribute"/>, or it is one of the
    /// playground's own key endpoints. No matched endpoint (unknown path) is let through, so the caller gets the
    /// normal 404 instead of a misleading 403.
    /// </summary>
    public static bool IsPublicEndpoint(Endpoint? endpoint, PathString path, string? method = null)
    {
        if (endpoint is null)
            return true;
        if (path.StartsWithSegments("/api/playground", StringComparison.OrdinalIgnoreCase))
            return true;

        var action = endpoint.Metadata.GetMetadata<ControllerActionDescriptor>();
        return endpoint.Metadata.GetMetadata<PublicApiAttribute>() is not null
               || PublicApiOperationFilter.IsPublic(action?.MethodInfo)
               || PublicApiRoutes.Find(method, endpoint) is not null;
    }

    /// <summary>
    /// A Live App that is not paid may not use keys (Sandbox keys always work). Answers 403 <c>live_needs_plan</c> and logs
    /// the call; true when refused.
    /// </summary>
    private static async Task<bool> RefuseUnpaidLiveAsync(
        HttpContext context, IPlaygroundKeyGate gate, PlaygroundKeyPass pass, string method, PathString path, string? tool)
    {
        var plan = await context.RequestServices.GetRequiredService<IPlaygroundPlanGate>().GetAsync(pass.Key.TenantId, context.RequestAborted);
        if (plan.KeysAllowed)
            return false;

        context.Request.Headers.Remove(McpAttestation.HeaderName);
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsJsonAsync(
            new { error = plan.Blocked, code = PlaygroundKeyPlan.BlockedCode, message = plan.Blocked }, context.RequestAborted);
        if (PlaygroundKeyScope.IsMcp(pass.Key.Scope) || tool is not null)
            await gate.RecordMcpUsageAsync(pass, method, path, StatusCodes.Status403Forbidden, 0, tool, null);
        else
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status403Forbidden, 0);
        return true;
    }

    private static Task WriteErrorAsync(HttpContext context, int status, string error)
    {
        context.Response.StatusCode = status;
        return context.Response.WriteAsJsonAsync(new { error }, context.RequestAborted);
    }
}
