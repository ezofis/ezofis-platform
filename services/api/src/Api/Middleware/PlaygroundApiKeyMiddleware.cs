using System.Diagnostics;
using Microsoft.AspNetCore.Mvc.Controllers;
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
/// </summary>
public sealed class PlaygroundApiKeyMiddleware
{
    /// <summary><c>HttpContext.Items</c> key holding the <see cref="PlaygroundKeyPass"/> of a key request.</summary>
    public const string PassItemKey = "PlaygroundKeyPass";

    /// <summary>Paths a key may never call: sign-in, platform admin, background jobs, Swagger.</summary>
    private static readonly PathString[] BlockedPrefixes =
    [
        new("/api/auth"),
        new("/api/admin"),
        new("/api/Signup"),
        new("/hangfire"),
        new("/swagger")
    ];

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

        var watch = Stopwatch.StartNew();
        if (!limiter.TryAcquire(pass.KeyHash))
        {
            context.Response.Headers.RetryAfter = "60";
            await WriteErrorAsync(context, StatusCodes.Status429TooManyRequests,
                $"Too many calls. This key may make {limiter.PermitsPerWindow} calls a minute.");
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status429TooManyRequests, watch.ElapsedMilliseconds);
            return;
        }

        if (!IsPublicEndpoint(context.GetEndpoint(), path))
        {
            await WriteErrorAsync(context, StatusCodes.Status403Forbidden,
                "This endpoint is not part of the public API, so API keys can't call it.");
            await gate.RecordUsageAsync(pass, method, path, StatusCodes.Status403Forbidden, watch.ElapsedMilliseconds);
            return;
        }

        if (!PlaygroundKeyScope.Allows(pass.Key.Scope, method))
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
    public static bool IsPublicEndpoint(Endpoint? endpoint, PathString path)
    {
        if (endpoint is null)
            return true;
        if (path.StartsWithSegments("/api/playground", StringComparison.OrdinalIgnoreCase))
            return true;

        var action = endpoint.Metadata.GetMetadata<ControllerActionDescriptor>();
        return endpoint.Metadata.GetMetadata<PublicApiAttribute>() is not null
               || PublicApiOperationFilter.IsPublic(action?.MethodInfo);
    }

    private static Task WriteErrorAsync(HttpContext context, int status, string error)
    {
        context.Response.StatusCode = status;
        return context.Response.WriteAsJsonAsync(new { error }, context.RequestAborted);
    }
}
