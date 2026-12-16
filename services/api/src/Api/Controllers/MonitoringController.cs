using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Dashboard › Monitoring: how the platform and every AI agent are running (volume, failures, speed, connected systems,
/// sign-ins), read from the customer's log database. Admins only, like Settings › Audit &amp; Logs, and off (404) while
/// Audit &amp; Logs is off for this tenant.
/// </summary>
[ApiController]
[Route("api/audit/monitoring")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class MonitoringController(
    ITenantProvider tenantProvider,
    AuditLogReader reader,
    AuditNameResolver names,
    ILogger<MonitoringController> logger) : ControllerBase
{
    /// <summary><c>range</c>: 1h, 24h (default), 7d or 30d. <c>agent</c> narrows runs, speed and failures to one agent.</summary>
    [HttpGet]
    public async Task<ActionResult<MonitoringSnapshot>> Get(
        [FromQuery] string? range, [FromQuery] string? environment, [FromQuery] string? agent, CancellationToken ct)
    {
        if (tenantProvider.GetTenantId() is not { } tenantId || await reader.SourceAsync(tenantId, ct) is not { } source)
            return NotFound();
        var env = environment?.Trim().ToLowerInvariant() is "app" or "sandbox" ? environment.Trim().ToLowerInvariant() : source.Environment;
        if (agent is { Length: > 128 })
            agent = agent[..128];
        try
        {
            var snapshot = await MonitoringReader.ReadAsync(source, env, MonitoringWindow.For(range, DateTimeOffset.UtcNow), agent, ct);
            return Ok(snapshot with { LatestFailures = await names.NameRowsAsync(source, snapshot.LatestFailures, ct) });
        }
        catch (Exception ex) when (ex is Npgsql.NpgsqlException or TimeoutException)
        {
            logger.LogWarning(ex, "Monitoring: the log database of tenant {TenantId} could not be read.", tenantId);
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "Monitoring could not be loaded. Try again." });
        }
    }
}
