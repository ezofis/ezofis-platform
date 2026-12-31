using System.Collections.Concurrent;
using System.Reflection;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Controllers.OAuth;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Filters;

/// <summary>
/// A tenant id sent in the query string, route, form or body must be the caller's own organization. Several endpoints
/// accept one and use it to pick the rows they read or the organization an AI service works in, which would get around
/// the <c>X-Tenant-Id</c> check in <c>TenantConnectionMiddleware</c>. Empty values are left for the action to fill in.
/// <para>
/// Not applied to signed-out calls, to platform staff routes (<c>/api/admin</c>, which name other organizations on
/// purpose), to the dashboard, which has its own rule (it also serves dashboard share links), or to the OAuth consent
/// page, where the person may choose the paired App or Sandbox and the controller accepts only that one.
/// </para>
/// </summary>
public sealed class TenantArgumentFilter(ITenantProvider tenantProvider) : IAsyncActionFilter
{
    private const string Name = "TenantId";
    private static readonly ConcurrentDictionary<Type, PropertyInfo?> Properties = new();

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        if (Applies(context) && context.ActionArguments.Any(a => NamesAnotherTenant(a.Key, a.Value, tenantProvider.GetTenantId())))
        {
            context.Result = new ObjectResult(new { error = "tenantId does not match the signed-in organization." })
            {
                StatusCode = StatusCodes.Status403Forbidden
            };
            return;
        }

        await next();
    }

    private static bool Applies(ActionExecutingContext context) =>
        context.HttpContext.User.Identity?.IsAuthenticated == true
        && !context.ActionDescriptor.EndpointMetadata.OfType<IAllowAnonymous>().Any()
        && !context.HttpContext.Request.Path.StartsWithSegments("/api/admin", StringComparison.OrdinalIgnoreCase)
        && (context.ActionDescriptor as ControllerActionDescriptor)?.ControllerTypeInfo.AsType() is var controller
        && controller != typeof(DashboardController)
        && controller != typeof(OAuthConsentController);

    private static bool NamesAnotherTenant(string argument, object? value, Guid? own)
    {
        if (value is null)
            return false;
        if (string.Equals(argument, Name, StringComparison.OrdinalIgnoreCase))
            return Differs(value, own);

        var property = Properties.GetOrAdd(value.GetType(), type =>
            type.GetProperty(Name, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase));
        return property is not null && Differs(property.GetValue(value), own);
    }

    private static bool Differs(object? tenant, Guid? own) => tenant switch
    {
        Guid id => id != Guid.Empty && id != own,
        string text => !string.IsNullOrWhiteSpace(text) && !(Guid.TryParse(text, out var id) && id == own),
        _ => false
    };
}
