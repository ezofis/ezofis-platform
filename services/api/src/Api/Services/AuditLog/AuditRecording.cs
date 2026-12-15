using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.Extensions.Options;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Logging;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// The signed-in person behind the current write request (POST, PUT, PATCH, DELETE), for the row-change triggers.
/// Null for reads, signed-out calls and background work, and while Audit &amp; Logs is off, so those cost nothing.
/// </summary>
public sealed class HttpAuditSession : IAuditSession
{
    private readonly IHttpContextAccessor _http;
    private readonly bool _enabled;

    public HttpAuditSession(IHttpContextAccessor http, IOptions<AuditLogDatabaseOptions> options)
    {
        _http = http;
        _enabled = options.Value.Enabled;
    }

    public AuditSessionValues? Current
    {
        get
        {
            if (!_enabled || _http.HttpContext is not { } context)
                return null;

            var method = context.Request.Method;
            if (HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method))
                return null;

            var actor = AuditActors.FromHttpContext(context);
            return actor.Type == "user"
                ? new AuditSessionValues(actor.Id, actor.Name, actor.Email, actor.CorrelationId)
                : null;
        }
    }
}

/// <summary><c>audit.Record</c>: queues a business event for the tenant's outbox. Returns at once.</summary>
public sealed class AuditRecorder : IAuditRecorder
{
    private readonly AuditWriteQueue _queue;
    private readonly IHttpContextAccessor _http;
    private readonly ITenantConnectionProvider _connection;
    private readonly bool _enabled;

    public AuditRecorder(
        AuditWriteQueue queue,
        IHttpContextAccessor http,
        ITenantConnectionProvider connection,
        IOptions<AuditLogDatabaseOptions> options)
    {
        _queue = queue;
        _http = http;
        _connection = connection;
        _enabled = options.Value.Enabled;
    }

    public void Record(AuditRecord record)
    {
        var connectionString = _connection.ConnectionString;
        if (string.IsNullOrEmpty(connectionString))
            return;

        var actor = _http.HttpContext is { } context ? AuditActors.FromHttpContext(context) : AuditActor.System;
        Record(connectionString, record, actor);
    }

    public void Record(string tenantConnectionString, AuditRecord record, AuditActor actor)
    {
        if (!_enabled || string.IsNullOrEmpty(tenantConnectionString))
            return;

        _queue.Enqueue(new AuditWorkItem(tenantConnectionString, null, false, AuditOutbox.FromRecord(record, actor)));
    }
}

public static class AuditActors
{
    /// <summary>The signed-in person (user), or system when nobody is signed in.</summary>
    public static AuditActor FromHttpContext(HttpContext context)
    {
        context.Items.TryGetValue(CorrelationIdMiddleware.CorrelationIdItemKey, out var correlation);
        var correlationId = correlation as string;
        var ip = context.Request.Headers["X-Forwarded-For"].FirstOrDefault()?.Split(',')[0].Trim()
                 ?? context.Connection.RemoteIpAddress?.ToString();

        var user = context.User;
        if (user.Identity?.IsAuthenticated != true)
            return new AuditActor("system", CorrelationId: correlationId, IpAddress: ip);

        var id = First(
            user.FindFirstValue(JwtRegisteredClaimNames.Sub),
            user.FindFirstValue("sub"),
            user.FindFirstValue(ClaimTypes.NameIdentifier),
            user.FindFirstValue("userId"),
            user.FindFirstValue("oid"));
        var email = First(
            user.FindFirstValue("email"),
            user.FindFirstValue(ClaimTypes.Email));
        var name = First(
            user.FindFirstValue("name"),
            user.FindFirstValue(ClaimTypes.Name),
            user.Identity?.Name,
            email);

        return new AuditActor("user", id, name, email, correlationId, ip);
    }

    private static string? First(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v))?.Trim();
}
