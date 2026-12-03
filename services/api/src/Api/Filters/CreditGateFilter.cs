using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Billing;

namespace SaaSApp.Api.Filters;

/// <summary>
/// Marks an action that needs credits (an upload, an AI action). With 0 credits left it is refused with
/// 402 <c>credits_exhausted</c> before it runs.
/// </summary>
[AttributeUsage(AttributeTargets.Method | AttributeTargets.Class, Inherited = true)]
public sealed class RequiresCreditsAttribute : Attribute;

/// <summary>
/// Global filter: checks <see cref="RequiresCreditsAttribute"/> actions before they run, and turns a
/// <see cref="CreditsExhaustedException"/> thrown deeper down (e.g. by the workflow start) into the same 402.
/// </summary>
public sealed class CreditGateFilter(ICreditGate gate, ITenantProvider tenants) : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var gated = context.ActionDescriptor.EndpointMetadata.OfType<RequiresCreditsAttribute>().Any();
        if (gated
            && tenants.GetTenantId() is { } tenantId
            && !await gate.HasCreditsAsync(tenantId, 1, context.HttpContext.RequestAborted))
        {
            context.Result = Exhausted();
            return;
        }

        var executed = await next();
        if (executed.Exception is CreditsExhaustedException && !executed.ExceptionHandled)
        {
            executed.Result = Exhausted();
            executed.ExceptionHandled = true;
        }
    }

    private static ObjectResult Exhausted() =>
        new(new { error = CreditsExhaustedException.DefaultMessage, code = CreditsExhaustedException.Code })
        {
            StatusCode = StatusCodes.Status402PaymentRequired,
        };
}
