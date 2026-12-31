using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>
/// A user's own mailbox is theirs alone: any connector call that names it (by route id, or a sign-in that reuses
/// it) answers 404 for everyone else, administrators included.
/// </summary>
public sealed class PrivateConnectorFilter : IAsyncActionFilter
{
    private readonly IConnectorService _connectors;
    private readonly ICurrentUserProvider _currentUser;

    public PrivateConnectorFilter(IConnectorService connectors, ICurrentUserProvider currentUser)
    {
        _connectors = connectors;
        _currentUser = currentUser;
    }

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var id = context.ActionArguments.TryGetValue("id", out var value) && value is Guid routeId
            ? routeId
            : context.ActionArguments.Values.OfType<ConnectorOAuthAuthorizeRequest>().FirstOrDefault()?.ConnectorId;
        if (id is { } connectorId && connectorId != Guid.Empty)
        {
            var connector = await _connectors.GetByIdAsync(connectorId, context.HttpContext.RequestAborted);
            if (connector != null
                && UserMailbox.IsPrivate(connector.ConfigJson)
                && connector.CreatedBy != _currentUser.GetUserId())
            {
                context.Result = new NotFoundResult();
                return;
            }
        }

        await next();
    }
}
