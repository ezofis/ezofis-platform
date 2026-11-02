using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Filters;

/// <summary>
/// Limits service tokens (<c>svc=agents</c>) to the routes the AI service needs. Runs after authorization, so the
/// caller is already identified. Users and every other kind of token are untouched.
/// </summary>
public sealed class ServiceTokenScopeFilter : IAsyncAuthorizationFilter
{
    private readonly ServiceAuthOptions _options;
    private readonly ILogger<ServiceTokenScopeFilter> _logger;

    public ServiceTokenScopeFilter(IOptions<ServiceAuthOptions> options, ILogger<ServiceTokenScopeFilter> logger)
    {
        _options = options.Value;
        _logger = logger;
    }

    public Task OnAuthorizationAsync(AuthorizationFilterContext context)
    {
        var mode = _options.ScopeEnforcement?.Trim() ?? ServiceAuthOptions.ScopeLog;
        if (string.Equals(mode, ServiceAuthOptions.ScopeOff, StringComparison.OrdinalIgnoreCase))
            return Task.CompletedTask;

        var http = context.HttpContext;
        var user = http.User;
        if (user.Identity?.IsAuthenticated != true
            || !string.Equals(user.FindFirst(ServiceTokenIssuer.ServiceClaim)?.Value, ServiceTokenIssuer.ServiceAgents,
                StringComparison.Ordinal))
            return Task.CompletedTask;

        var method = http.Request.Method;
        var path = http.Request.Path.Value ?? string.Empty;
        if (ServiceRouteGuard.IsAllowed(method, path))
            return Task.CompletedTask;

        var enforce = string.Equals(mode, ServiceAuthOptions.ScopeEnforce, StringComparison.OrdinalIgnoreCase);
        _logger.LogWarning(
            "Service token called a route outside its scope: {Method} {Path} (tenant {TenantId}, mode {Mode}, {Outcome}).",
            method, path, user.FindFirst("tid")?.Value, mode, enforce ? "blocked" : "allowed, not enforced yet");

        if (enforce)
            context.Result = new ObjectResult(new { error = "This route is not available to service tokens." })
            {
                StatusCode = StatusCodes.Status403Forbidden
            };

        return Task.CompletedTask;
    }
}
