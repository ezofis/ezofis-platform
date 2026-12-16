using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.Api.Services.AuditLog;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Settings › Audit &amp; Logs, read from the customer's log database (one per customer, App and Sandbox). Admins only,
/// like the Event Log it replaces. <c>GET status</c> says whether it is on for this tenant; while it is off the web keeps
/// the old Event Log page.
/// </summary>
[ApiController]
[Route("api/audit")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class AuditLogsController(
    ITenantProvider tenantProvider,
    AuditLogReader reader,
    AuditNameResolver names,
    IAuditRecorder recorder,
    ILogger<AuditLogsController> logger) : ControllerBase
{
    public sealed record StatusResponse(bool Enabled, string? Environment, IReadOnlyList<AuditRetentionRule> Retention, IReadOnlyList<AuditAgentOption> Agents);

    public sealed record EventsResponse(IReadOnlyList<AuditEventRow> Items, string? NextCursor, DateTimeOffset From, DateTimeOffset To,
        bool BeforeLivePeriod);

    public sealed record ArchiveRequest(string Month, string? Reason, string? Environment);

    [HttpGet("status")]
    public async Task<ActionResult<StatusResponse>> Status(CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return Ok(new StatusResponse(false, null, [], []));
        try
        {
            return Ok(new StatusResponse(true, source.Environment, await reader.RetentionAsync(source, ct),
                await reader.RecentAgentsAsync(source, source.Environment, ct)));
        }
        catch (Exception ex) when (ex is Npgsql.NpgsqlException or TimeoutException)
        {
            logger.LogWarning(ex, "Audit & Logs: the log database of tenant {TenantId} could not be read.", source.TenantId);
            return Ok(new StatusResponse(false, source.Environment, [], []));
        }
    }

    /// <summary>Newest first, 50 per page. Pass <c>cursor</c> from the previous page for the next one.</summary>
    [HttpGet("events")]
    public async Task<ActionResult<EventsResponse>> Events(
        [FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to, [FromQuery] string? environment,
        [FromQuery] string? view, [FromQuery] string? category, [FromQuery] string? agent, [FromQuery] string? actorType,
        [FromQuery] string? result, [FromQuery] string? severity, [FromQuery] string? search, [FromQuery] string? cursor,
        CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        if (!TryFilter(source, from, to, environment, view, category, agent, actorType, result, severity, search, out var filter, out var error))
            return BadRequest(new { error });
        filter = filter with { SearchIds = await names.SearchIdsAsync(source, filter.Search, ct) };

        var page = await reader.ListAsync(source, filter, cursor, ct);
        var retention = await reader.RetentionAsync(source, ct);
        var live = retention.FirstOrDefault(r => r.Table == "events" && r.Environment == filter.Environment)?.LiveMonths ?? 12;
        var liveStart = new DateTimeOffset(DateTime.UtcNow.Year, DateTime.UtcNow.Month, 1, 0, 0, 0, TimeSpan.Zero).AddMonths(-live);
        return Ok(new EventsResponse(await names.NameRowsAsync(source, page.Items, ct), page.NextCursor, filter.From, filter.To, filter.From < liveStart));
    }

    /// <summary>The numbers on the quick-view tabs for the same filters as <c>events</c> (the view is left out).</summary>
    [HttpGet("counts")]
    public async Task<ActionResult<AuditViewCounts>> Counts(
        [FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to, [FromQuery] string? environment,
        [FromQuery] string? category, [FromQuery] string? agent, [FromQuery] string? actorType,
        [FromQuery] string? result, [FromQuery] string? severity, [FromQuery] string? search, CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        if (!TryFilter(source, from, to, environment, null, category, agent, actorType, result, severity, search, out var filter, out var error))
            return BadRequest(new { error });
        filter = filter with { SearchIds = await names.SearchIdsAsync(source, filter.Search, ct) };
        return Ok(await reader.CountsAsync(source, filter, ct));
    }

    [HttpGet("events/{id:guid}")]
    public async Task<ActionResult<AuditEventDetail>> Event(Guid id, [FromQuery] string? environment, CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        var detail = await reader.GetEventAsync(source, id, Env(source, environment), ct);
        return detail is null ? NotFound() : Ok(await names.NameDetailAsync(source, detail, ct));
    }

    [HttpGet("runs/{runId:guid}")]
    public async Task<ActionResult<AuditRun>> Run(Guid runId, [FromQuery] string? environment, CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        var run = await reader.GetRunAsync(source, runId, Env(source, environment), ct);
        return run is null ? NotFound() : Ok(run);
    }

    /// <summary>CSV of the current filter, at most 100,000 rows. The export is itself recorded.</summary>
    [HttpGet("export")]
    public async Task<IActionResult> Export(
        [FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to, [FromQuery] string? environment,
        [FromQuery] string? view, [FromQuery] string? category, [FromQuery] string? agent, [FromQuery] string? actorType,
        [FromQuery] string? result, [FromQuery] string? severity, [FromQuery] string? search, CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        if (!TryFilter(source, from, to, environment, view, category, agent, actorType, result, severity, search, out var filter, out var error))
            return BadRequest(new { error });
        filter = filter with { SearchIds = await names.SearchIdsAsync(source, filter.Search, ct) };

        Response.ContentType = "text/csv; charset=utf-8";
        Response.Headers.ContentDisposition =
            $"attachment; filename=\"audit-logs-{filter.From:yyyyMMdd}-{filter.To:yyyyMMdd}.csv\"";
        var rows = 0;
        await using (var writer = new StreamWriter(Response.Body, new UTF8Encoding(true), 64 * 1024, leaveOpen: true))
        {
            await writer.WriteLineAsync("Time (UTC),Category,Action,Event,Result,Severity,Done by,Type,Email,Agent,On,Target id,Run id");
            await foreach (var e in reader.ExportAsync(source, filter, ct))
            {
                rows++;
                await writer.WriteLineAsync(string.Join(',',
                    Csv(e.CreatedAt.UtcDateTime.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture)), Csv(e.Category),
                    Csv(e.Action), Csv(e.Title), Csv(e.Result), Csv(e.Severity), Csv(e.ActorName), Csv(e.ActorType), Csv(e.ActorEmail),
                    Csv(e.Agent), Csv(e.TargetName ?? e.TargetType), Csv(e.TargetId), Csv(e.RunId?.ToString())));
            }
        }
        recorder.Record(new AuditRecord("settings", "audit.exported", $"Exported {rows:N0} audit log row(s)",
            Context: new { from = filter.From, to = filter.To, environment = filter.Environment, view, category, agent, search, rows }));
        return new EmptyResult();
    }

    /// <summary>
    /// "Request archived logs" for a month past the live period. Phase 1 has no self-service restore: the request is
    /// recorded in the customer's own log and in the server log for Ezofis support.
    /// </summary>
    [HttpPost("archive-requests")]
    public async Task<IActionResult> RequestArchive([FromBody] ArchiveRequest request, CancellationToken ct)
    {
        var source = await SourceAsync(ct);
        if (source is null)
            return NotFound();
        if (!DateTime.TryParseExact(request.Month, "yyyy-MM", CultureInfo.InvariantCulture, DateTimeStyles.None, out var month))
            return BadRequest(new { error = "Month must look like 2025-03." });
        var env = Env(source, request.Environment);
        var reason = request.Reason?.Trim() is { Length: > 0 } r ? (r.Length > 1000 ? r[..1000] : r) : null;

        recorder.Record(new AuditRecord("system", "audit.archive_requested", $"Requested archived logs for {month:MMMM yyyy}",
            Context: new { month = request.Month, environment = env, reason }));
        logger.LogWarning("Audit & Logs: tenant {TenantId} requested archived logs for {Month} ({Environment}). Reason: {Reason}",
            source.TenantId, request.Month, env, reason ?? "-");
        return Accepted(new { requested = true });
    }

    // ---------------------------------------------------------------- helpers

    private async Task<AuditLogSource?> SourceAsync(CancellationToken ct) =>
        tenantProvider.GetTenantId() is { } tenantId ? await reader.SourceAsync(tenantId, ct) : null;

    private static string Env(AuditLogSource source, string? requested) =>
        requested?.Trim().ToLowerInvariant() is "app" or "sandbox" ? requested.Trim().ToLowerInvariant() : source.Environment;

    internal static bool TryFilter(AuditLogSource source, DateTimeOffset? from, DateTimeOffset? to, string? environment, string? view,
        string? category, string? agent, string? actorType, string? result, string? severity, string? search,
        out AuditEventFilter filter, out string? error)
    {
        var end = to ?? DateTimeOffset.UtcNow;
        var start = from ?? end.AddDays(-7);
        filter = null!;
        error = null;
        if (start >= end)
        {
            error = "'from' must be before 'to'.";
            return false;
        }
        if (end - start > AuditLogReader.MaxWindow)
        {
            error = "The time range can be at most 12 months.";
            return false;
        }
        var cats = string.IsNullOrWhiteSpace(category)
            ? null
            : category.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(20).ToList();
        filter = new AuditEventFilter(start, end, Env(source, environment),
            view?.Trim().ToLowerInvariant() is "ai" or "security" or "changes" or "attention" ? view.Trim().ToLowerInvariant() : null,
            cats, agent, actorType, result, severity, search is { Length: > 200 } ? search[..200] : search);
        return true;
    }

    /// <summary>CSV cell; also stops spreadsheet formulas (=, +, -, @ at the start).</summary>
    internal static string Csv(string? value)
    {
        if (string.IsNullOrEmpty(value))
            return string.Empty;
        if (value[0] is '=' or '+' or '-' or '@' or '\t' or '\r')
            value = "'" + value;
        return value.IndexOfAny([',', '"', '\n', '\r']) >= 0 ? "\"" + value.Replace("\"", "\"\"") + "\"" : value;
    }
}
