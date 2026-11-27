using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// Document timeline events for calls through the EZOFIS MCP server (design 3.6, 11.5, N-06): reads ("Viewed via MCP") and
/// changes of one document write a timeline row with the person and "via MCP (client, key hint)", as the web viewer logs
/// views today. The tool comes from the matched route in the MCP catalogue (<see cref="McpCallContext.Route"/>), never
/// from a header. Only successful answers are logged; a logging failure never fails the call.
/// </summary>
public sealed class McpDocumentTimelineFilter : IAsyncActionFilter
{
    /// <summary>Tool → timeline title. Tools on one document only (route values <c>itemId</c> and <c>id</c> or <c>repositoryId</c>).</summary>
    internal static readonly IReadOnlyDictionary<string, string> Titles = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["doc_get"] = "Viewed via MCP",
        ["doc_workspace"] = "Viewed via MCP",
        ["doc_ai_summary"] = "AI summary read via MCP",
        ["doc_metadata_update"] = "Fields changed via MCP",
        ["doc_comment_add"] = "Comment added via MCP",
        ["doc_share"] = "Shared via MCP",
        ["doc_related_save"] = "Related documents changed via MCP",
        ["doc_trash"] = "Moved to the bin via MCP",
        ["retention_legal_hold_set"] = "Legal hold changed via MCP",
        ["retention_unhide"] = "Shown again via MCP",
        ["retention_restore"] = "Restored from the retention bin via MCP",
    };

    public const string EventType = "mcp";

    private readonly IRepositoryItemActivityService _activity;
    private readonly ITenantProvider _tenantProvider;
    private readonly ILogger<McpDocumentTimelineFilter> _logger;

    public McpDocumentTimelineFilter(
        IRepositoryItemActivityService activity,
        ITenantProvider tenantProvider,
        ILogger<McpDocumentTimelineFilter> logger)
    {
        _activity = activity;
        _tenantProvider = tenantProvider;
        _logger = logger;
    }

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var executed = await next();
        var call = McpCallContext.From(context.HttpContext);
        if (call is null || executed.Exception is not null && !executed.ExceptionHandled)
            return;
        if (Plan(call, context.RouteData.Values, StatusOf(executed.Result)) is not { } plan)
            return;
        if (_tenantProvider.GetTenantId() is not Guid tenantId)
            return;

        try
        {
            await _activity.AddTimelineEventAsync(
                plan.RepositoryId,
                tenantId,
                plan.ItemId,
                new AddRepositoryItemTimelineEventRequest(plan.Title, call.Describe(), EventType),
                UserId(context.HttpContext.User),
                context.HttpContext.RequestAborted);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "MCP timeline event for {Tool} on item {ItemId} was not written", plan.Tool, plan.ItemId);
        }
    }

    internal sealed record TimelinePlan(string Tool, Guid RepositoryId, Guid ItemId, string Title);

    /// <summary>Which event to write, or null (not a document tool, not a success, ids missing).</summary>
    internal static TimelinePlan? Plan(McpCallContext call, IDictionary<string, object?> routeValues, int status)
    {
        if (status is < 200 or >= 300)
            return null;
        var tool = call.Route.Tools.FirstOrDefault(Titles.ContainsKey);
        if (tool is null)
            return null;
        // The MCP server reads documents for another tool's confirmation facts (doc_share reads doc_get); that is not the
        // person viewing or changing the document, so it is not logged as such.
        if (call.Tool is not null && !call.Route.Tools.Contains(call.Tool, StringComparer.Ordinal))
            return null;
        if (!TryGuid(routeValues, "itemId", out var itemId))
            return null;
        if (!TryGuid(routeValues, "id", out var repositoryId) && !TryGuid(routeValues, "repositoryId", out repositoryId))
            return null;
        return new TimelinePlan(tool, repositoryId, itemId, Titles[tool]);
    }

    private static bool TryGuid(IDictionary<string, object?> values, string key, out Guid id)
    {
        id = Guid.Empty;
        return values.TryGetValue(key, out var raw) && raw is not null && Guid.TryParse(raw.ToString(), out id);
    }

    /// <summary><c>Ok(x)</c> carries 200; a result without a status code is sent as 200.</summary>
    private static int StatusOf(IActionResult? result) =>
        result is IStatusCodeActionResult { StatusCode: int code } ? code : StatusCodes.Status200OK;

    private static Guid? UserId(ClaimsPrincipal user)
    {
        var raw = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub") ?? user.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }
}
