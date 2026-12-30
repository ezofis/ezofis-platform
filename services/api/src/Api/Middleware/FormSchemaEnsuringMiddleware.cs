using SaaSApp.Api.Services.Forms;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Ensures the Master-form access columns (wForm."viewUser", text superUser/entryUser) exist before
/// /api/form requests. Applies once per tenant (cached). Required for tenants created before
/// Master-form access lists; see scripts/postgres/AddFormAccessUsers.sql.
/// </summary>
public sealed class FormSchemaEnsuringMiddleware
{
    private readonly RequestDelegate _next;

    public FormSchemaEnsuringMiddleware(RequestDelegate next) => _next = next;

    public async Task InvokeAsync(
        HttpContext context,
        ITenantProvider tenantProvider,
        ITenantConnectionProvider connectionProvider)
    {
        var path = context.Request.Path.Value ?? "";
        if (!path.StartsWith("/api/form", StringComparison.OrdinalIgnoreCase))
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

        await TenantSchemaEnsureHelper.EnsureFormAccessColumnsAsync(
            tenantId.Value,
            conn,
            FormService.FormAccessColumnsMarkerSql,
            () => FormService.EnsureFormAccessColumnsAsync(conn, context.RequestAborted),
            context.RequestAborted);

        await TenantSchemaEnsureHelper.EnsureFormPublicLinksAsync(
            tenantId.Value,
            conn,
            () => FormPublicLinkService.EnsureSchemaAsync(conn, context.RequestAborted),
            context.RequestAborted);

        await _next(context);
    }
}
