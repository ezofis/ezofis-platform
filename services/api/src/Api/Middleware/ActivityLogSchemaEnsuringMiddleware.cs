using Microsoft.Extensions.Options;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Options;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Ensures activitylog schema (ApiAccessLogs + EventLogs) exists in the tenant DB.
/// Applies once per tenant (cached). No-op when both ActivityLog and EventLog are disabled.
/// </summary>
public sealed class ActivityLogSchemaEnsuringMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ActivityLogOptions _activityLogOptions;
    private readonly EventLogOptions _eventLogOptions;
    private readonly bool _auditLogEnabled;

    public ActivityLogSchemaEnsuringMiddleware(
        RequestDelegate next,
        IOptions<ActivityLogOptions> activityLogOptions,
        IOptions<EventLogOptions> eventLogOptions,
        IOptions<AuditLogDatabaseOptions> auditLogOptions)
    {
        _next = next;
        _activityLogOptions = activityLogOptions.Value;
        _eventLogOptions = eventLogOptions.Value;
        _auditLogEnabled = auditLogOptions.Value.Enabled;
    }

    public async Task InvokeAsync(
        HttpContext context,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider,
        IActivityLogSchemaService schemaService)
    {
        if (!_activityLogOptions.Enabled && !_eventLogOptions.Enabled)
        {
            await _next(context);
            return;
        }

        var path = context.Request.Path.Value ?? "";
        if (!path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
        {
            await _next(context);
            return;
        }

        var tenantId = tenantProvider.GetTenantId();
        var conn = connectionProvider.ConnectionString;
        if (tenantId == null || string.IsNullOrEmpty(conn))
        {
            await _next(context);
            return;
        }

        // Ensure both tables (same DDL script is idempotent).
        await TenantSchemaEnsureHelper.EnsureActivityLogSchemaAsync(
            tenantId.Value,
            conn,
            () => schemaService.ApplyBaseSchemaAsync(conn, context.RequestAborted),
            context.RequestAborted);

        await TenantSchemaEnsureHelper.EnsureEventLogSchemaAsync(
            tenantId.Value,
            conn,
            () => schemaService.ApplyBaseSchemaAsync(conn, context.RequestAborted),
            context.RequestAborted);

        await TenantSchemaEnsureHelper.EnsureAuditOutboxSchemaAsync(
            tenantId.Value,
            conn,
            () => schemaService.ApplyAuditOutboxSchemaAsync(conn, context.RequestAborted),
            context.RequestAborted);

        // Row-change triggers only while Audit & Logs is on: they fill the outbox, which only the log worker empties.
        // A failure here must never fail the request: it is tried again on the next one.
        if (_auditLogEnabled)
        {
            try
            {
                await TenantSchemaEnsureHelper.EnsureAuditTriggersAsync(
                    tenantId.Value,
                    conn,
                    () => schemaService.ApplyAuditTriggersAsync(conn, context.RequestAborted),
                    context.RequestAborted);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                context.RequestServices.GetService<ILogger<ActivityLogSchemaEnsuringMiddleware>>()
                    ?.LogWarning(ex, "Audit triggers could not be added for tenant {TenantId}", tenantId);
            }
        }

        await _next(context);
    }
}
