using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Adds a request's submit, approve, reject or upload to Audit &amp; Logs once the call has succeeded. Request data
/// lives in per-workflow tables that the row-change triggers do not watch.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class AuditRequestAttribute : Attribute, IAsyncActionFilter
{
    private readonly string? _action;

    /// <param name="action">"submitted" or "uploaded"; null takes it from the call's review or action.</param>
    public AuditRequestAttribute(string? action = null) => _action = action;

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var executed = await next();
        if (executed.Exception is not null || !Succeeded(executed.Result))
            return;

        var action = _action ?? Verb(context.ActionArguments.Values);
        var (category, title) = action == "uploaded"
            ? ("data", "Uploaded a file to a request")
            : ("workflow", $"Request {action}");
        var target = context.ActionArguments.TryGetValue("instanceId", out var instanceId) ? instanceId?.ToString() : null;

        context.HttpContext.RequestServices.GetService<IAuditRecorder>()?.Record(new AuditRecord(
            category, $"request.{action.ToLowerInvariant().Replace(' ', '_')}", title,
            TargetType: target is null ? null : "request", TargetId: target));
    }

    internal static bool Succeeded(IActionResult? result) =>
        result is IStatusCodeActionResult { StatusCode: null or < 400 } or FileResult;

    private static string Verb(IEnumerable<object?> arguments)
    {
        var review = arguments.Select(a => a switch
        {
            Controllers.MoveToNextStepRequest r => r.Review,
            Controllers.BulkMoveToNextStepRequest r => r.Review,
            Controllers.PerformActionRequest r => r.Action.ToString(),
            _ => null
        }).FirstOrDefault(v => v is not null)?.Trim();

        if (string.IsNullOrEmpty(review)) return "submitted";
        if (review.StartsWith("Reject", StringComparison.OrdinalIgnoreCase)) return "rejected";
        if (review.StartsWith("Approve", StringComparison.OrdinalIgnoreCase)) return "approved";
        if (review.Equals("Submit", StringComparison.OrdinalIgnoreCase)) return "submitted";
        return $"actioned: {(review.Length > 40 ? review[..40] : review)}";
    }
}

/// <summary>Adds a file filed into a folder to Audit &amp; Logs once the call has succeeded.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class AuditDocumentUploadAttribute : Attribute, IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var executed = await next();
        if (executed.Exception is not null || !AuditRequestAttribute.Succeeded(executed.Result))
            return;

        // The route's {id} is the folder on the items routes and the staged file on the index route.
        var target = context.ActionArguments.TryGetValue("id", out var id) ? id?.ToString() : null;
        context.HttpContext.RequestServices.GetService<IAuditRecorder>()?.Record(new AuditRecord(
            "data", "document.uploaded", "Uploaded a file to a folder",
            TargetType: target is null ? null : "document", TargetId: target));
    }
}

/// <summary>Adds a sign-in, or a refused one, to the organisation's Audit &amp; Logs.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class AuditSignInAttribute : Attribute, IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var executed = await next();
        if (executed.Exception is not null || executed.Result is not ObjectResult result)
            return;

        var refused = result.StatusCode == StatusCodes.Status401Unauthorized;
        // A two-step or set-password answer is not a sign-in yet.
        if (!refused && result.Value?.GetType().Name != "LoginSuccess")
            return;

        var services = context.HttpContext.RequestServices;
        var connection = services.GetService<ITenantConnectionProvider>()?.ConnectionString;
        if (string.IsNullOrEmpty(connection))
            return;

        var email = context.ActionArguments.Values
            .Select(a => a?.GetType().GetProperty("Email")?.GetValue(a) as string)
            .FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));
        var actor = AuditActors.FromHttpContext(context.HttpContext);

        services.GetService<IAuditRecorder>()?.Record(
            connection,
            new AuditRecord("sign_in", refused ? "sign_in.failed" : "sign_in.success",
                refused ? "Sign-in failed" : "Signed in",
                Result: refused ? "failed" : "success",
                Severity: refused ? "warning" : "info"),
            actor with { Type = "user", Name = email, Email = email });
    }
}
