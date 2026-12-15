using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>What the Alerts tab shows. <c>Ready</c> is false until scripts/2026-12-15_audit_log_alerts.sql ran on the log database.</summary>
public sealed record MonitoringAlertsView(bool Ready, string Environment, IReadOnlyList<AlertRule> Rules, IReadOnlyList<AlertRow> Alerts);

public sealed record AlertTestResult(IReadOnlyList<AlertNotice> Sent);

/// <summary>
/// Dashboard › Monitoring › Alerts: the admins' alert rules (stored in the customer's log database) and the alerts the
/// 5-minute alert job fired. Teams webhook addresses are write-only: the API says only whether a rule has one.
/// </summary>
[ApiController]
[Route("api/audit/monitoring")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class MonitoringAlertsController(
    ITenantProvider tenantProvider,
    AuditLogReader reader,
    IAlertNotifier notifier,
    ILogger<MonitoringAlertsController> logger) : ControllerBase
{
    [HttpGet("alerts")]
    public async Task<ActionResult<MonitoringAlertsView>> Get([FromQuery] string? environment, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { } source)
            return NotFound();
        var env = Env(environment, source);
        return await Try(async () =>
        {
            var rules = await AlertStore.ListRulesAsync(source.ConnectionString, env, ct);
            var alerts = rules is null ? null : await AlertStore.ListAlertsAsync(source.ConnectionString, env, 100, ct);
            return Ok(new MonitoringAlertsView(rules is not null && alerts is not null, env, rules ?? [], alerts ?? []));
        });
    }

    [HttpPost("alerts/{id:guid}/acknowledge")]
    public async Task<IActionResult> Acknowledge(Guid id, [FromQuery] string? environment, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { WriterConnectionString: { } writer } source)
            return NotFound();
        return await Try(async () => await AlertStore.AcknowledgeAsync(writer, id, Env(environment, source), UserName(), ct)
            ? NoContent()
            : NotFound(new { error = "This alert is not open." }));
    }

    [HttpPost("alert-rules")]
    public async Task<ActionResult<AlertRule>> Create([FromBody] AlertRuleInput input, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { WriterConnectionString: { } writer } source)
            return NotFound();
        var (rule, error) = AlertStore.Validate(input, source.Environment);
        if (rule is null)
            return BadRequest(new { error });
        return await Try(async () =>
        {
            try
            {
                return Ok(await AlertStore.CreateRuleAsync(writer, rule, UserName(), ct));
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { error = ex.Message });
            }
        });
    }

    /// <summary><c>teamsWebhook</c>: leave it out (null) to keep the saved one, "" to remove it.</summary>
    [HttpPut("alert-rules/{id:guid}")]
    public async Task<ActionResult<AlertRule>> Update(Guid id, [FromBody] AlertRuleInput input, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { WriterConnectionString: { } writer } source)
            return NotFound();
        var (rule, error) = AlertStore.Validate(input, source.Environment);
        if (rule is null)
            return BadRequest(new { error });
        return await Try(async () => await AlertStore.UpdateRuleAsync(writer, id, rule, ct) is { } saved
            ? Ok(saved)
            : NotFound());
    }

    [HttpDelete("alert-rules/{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, [FromQuery] string? environment, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { WriterConnectionString: { } writer } source)
            return NotFound();
        return await Try(async () => await AlertStore.DeleteRuleAsync(writer, id, Env(environment, source), ct) ? NoContent() : NotFound());
    }

    /// <summary>Sends a test message to the rule's emails and Teams channel, so the admin can see it arrives.</summary>
    [HttpPost("alert-rules/{id:guid}/test")]
    public async Task<ActionResult<AlertTestResult>> Test(Guid id, [FromQuery] string? environment, CancellationToken ct)
    {
        if (await SourceAsync(ct) is not { WriterConnectionString: { } writer } source)
            return NotFound();
        var env = Env(environment, source);
        return await Try(async () =>
        {
            var rule = (await AlertStore.ListRulesAsync(source.ConnectionString, env, ct))?.FirstOrDefault(r => r.Id == id);
            if (rule is null)
                return NotFound();
            if (rule.NotifyEmails.Count == 0 && !rule.HasTeamsWebhook)
                return BadRequest(new { error = "Add an email address or a Teams channel first." });
            var webhook = rule.HasTeamsWebhook ? await AlertStore.TeamsWebhookAsync(writer, id, ct) : null;
            var sent = await notifier.NotifyAsync(
                new AlertNotification("EZOFIS", rule, rule.Threshold, DateTimeOffset.UtcNow, Test: true), webhook, ct);
            return Ok(new AlertTestResult(sent));
        });
    }

    private async Task<AuditLogSource?> SourceAsync(CancellationToken ct) =>
        tenantProvider.GetTenantId() is { } tenantId ? await reader.SourceAsync(tenantId, ct) : null;

    private static string Env(string? environment, AuditLogSource source) =>
        environment?.Trim().ToLowerInvariant() is "app" or "sandbox" ? environment.Trim().ToLowerInvariant() : source.Environment;

    private string? UserName()
    {
        var name = User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email) ?? User.FindFirstValue(ClaimTypes.Name);
        return name is { Length: > 256 } ? name[..256] : name;
    }

    private async Task<ActionResult> Try(Func<Task<ActionResult>> action)
    {
        try
        {
            return await action();
        }
        catch (Exception ex) when (ex is Npgsql.NpgsqlException or TimeoutException)
        {
            logger.LogWarning(ex, "Monitoring alerts: the log database of tenant {TenantId} could not be used.", tenantProvider.GetTenantId());
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "Alerts could not be loaded. Try again." });
        }
    }
}
