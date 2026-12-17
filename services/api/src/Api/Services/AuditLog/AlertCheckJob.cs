using System.Collections.Concurrent;
using System.Text.Json;
using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>What one check of one log database did.</summary>
public sealed record AlertCheckResult(string LogDatabase)
{
    public int Rules { get; set; }
    public List<string> Fired { get; } = [];
    public List<string> Resolved { get; } = [];
    public bool Skipped { get; set; }
    /// <summary>Alerts still open or acknowledged after the check.</summary>
    public int OpenAfter { get; set; }
}

/// <summary>
/// Monitoring alerts (Hangfire, every 5 minutes): for every customer's log database, with the owner role, works out each
/// enabled rule's value over its window. A rule at or over its threshold opens one alert and notifies its emails and Teams
/// channel; it does not fire again while that alert is open or acknowledged. Once the value is back under the threshold
/// (or the rule is turned off or deleted) the alert is resolved. A failure on one customer never stops the others.
/// A log database with nothing new is not opened: no events or agent runs copied in since its last check (going by
/// <c>catalog."TenantLogHourlyTotals"</c>) and no alert left open means no rule can fire or resolve. It is still checked
/// every <see cref="FullCheckEvery"/>, so a rule added or changed on a quiet customer is picked up.
/// </summary>
public sealed class AlertCheckJob(
    IDbContextFactory<CatalogDbContext> catalog,
    IAlertNotifier notifier,
    IOptions<AuditLogDatabaseOptions> options,
    ILogger<AlertCheckJob> logger)
{
    public const string JobId = "audit-monitoring-alerts";
    private const long LockKey = 0x4155_4449_5432; // "AUDIT2": one check per log database at a time
    public static readonly TimeSpan FullCheckEvery = TimeSpan.FromMinutes(30);

    private sealed record LastCheck(DateTimeOffset StartedAt, int OpenAfter);

    // Per log database, in this API instance. Another instance (or a restart) has none, so it simply checks.
    private static readonly ConcurrentDictionary<string, LastCheck> LastChecks = new(StringComparer.Ordinal);

    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    [AutomaticRetry(Attempts = 0)]
    public async Task RunAsync(CancellationToken ct)
    {
        if (!options.Value.Enabled)
            return;

        var targets = await LogDatabaseTargets.ReadAsync(catalog, logger, ct);
        var lastActivity = await LastActivityAsync(ct);
        int fired = 0, failed = 0;
        foreach (var target in targets)
        {
            ct.ThrowIfCancellationRequested();
            var now = DateTimeOffset.UtcNow;
            if (CanSkip(target.Name, lastActivity, now))
                continue;
            try
            {
                var result = await CheckAsync(target, now, ct);
                fired += result.Fired.Count;
                if (result.Skipped)
                    LastChecks.TryRemove(target.Name, out _);
                else
                    LastChecks[target.Name] = new LastCheck(now, result.OpenAfter);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                failed++;
                LastChecks.TryRemove(target.Name, out _);
                logger.LogWarning(ex, "Monitoring alert check failed on {LogDatabase}.", target.Name);
            }
        }
        if (fired > 0 || failed > 0)
            logger.LogInformation("Monitoring alerts: {Databases} log database(s), {Fired} alert(s) fired, {Failed} failed.", targets.Count, fired, failed);
    }

    /// <summary>One log database at <paramref name="now"/>.</summary>
    public async Task<AlertCheckResult> CheckAsync(LogDatabaseTarget target, DateTimeOffset now, CancellationToken ct)
    {
        var result = new AlertCheckResult(target.Name);
        var cs = new NpgsqlConnectionStringBuilder(target.OwnerConnectionString) { Database = target.Name, Pooling = false, Enlist = false };
        await using var conn = new NpgsqlConnection(cs.ConnectionString);
        await conn.OpenAsync(ct);
        await ExecAsync(conn, $"SET ROLE {LogDatabaseCreator.OwnerRole}", ct);

        await using (var has = new NpgsqlCommand("SELECT to_regclass('audit.alert_rules') IS NOT NULL AND to_regclass('audit.alerts') IS NOT NULL", conn))
        {
            if (await has.ExecuteScalarAsync(ct) is not true)
            {
                result.Skipped = true; // scripts/2026-12-15_audit_log_alerts.sql has not run on this one yet
                return result;
            }
        }
        await using (var lockCmd = new NpgsqlCommand($"SELECT pg_try_advisory_lock({LockKey})", conn))
        {
            if (await lockCmd.ExecuteScalarAsync(ct) is not true)
            {
                result.Skipped = true;
                return result;
            }
        }

        try
        {
            // Rules turned off or deleted: their open alerts end.
            await using (var orphan = new NpgsqlCommand(
                """
                UPDATE audit.alerts a SET state = 'resolved', resolved_at = @now
                WHERE a.state IN ('open', 'acknowledged')
                  AND NOT EXISTS (SELECT 1 FROM audit.alert_rules r WHERE r.id = a.rule_id AND r.enabled)
                """, conn))
            {
                orphan.Parameters.AddWithValue("now", now);
                await orphan.ExecuteNonQueryAsync(ct);
            }

            foreach (var rule in await EnabledRulesAsync(conn, ct))
            {
                result.Rules++;
                var value = await ValueAsync(conn, rule.Rule, now, ct);
                if (value is { } v && v >= rule.Rule.Threshold)
                {
                    if (await OpenAsync(conn, rule, v, now, ct) is { } alertId)
                    {
                        result.Fired.Add(rule.Rule.Name);
                        var notices = await notifier.NotifyAsync(new AlertNotification(target.CustomerName, rule.Rule, v, now), rule.TeamsWebhook, ct);
                        await SaveNoticesAsync(conn, alertId, notices, ct);
                    }
                }
                else if (await ResolveAsync(conn, rule.Rule.Id, now, ct))
                {
                    result.Resolved.Add(rule.Rule.Name);
                }
            }

            await using (var open = new NpgsqlCommand("SELECT count(*)::int FROM audit.alerts WHERE state IN ('open', 'acknowledged')", conn))
                result.OpenAfter = (int)(await open.ExecuteScalarAsync(ct))!;
        }
        finally
        {
            await ExecAsync(conn, $"SELECT pg_advisory_unlock({LockKey})", CancellationToken.None);
        }
        return result;
    }

    /// <summary>
    /// True when the last full check of <paramref name="logDatabase"/> left no alert open, was less than
    /// <see cref="FullCheckEvery"/> ago, and nothing has been copied into it since (its customers' hourly totals in the
    /// catalog have not changed). Then no rule can fire or resolve, so the log database is not opened.
    /// </summary>
    internal static bool CanSkip(string logDatabase, IReadOnlyDictionary<string, DateTimeOffset> lastActivity, DateTimeOffset now)
    {
        if (!LastChecks.TryGetValue(logDatabase, out var last))
            return false;
        if (last.OpenAfter > 0 || now - last.StartedAt >= FullCheckEvery)
            return false;
        return !lastActivity.TryGetValue(logDatabase, out var activity) || activity < last.StartedAt;
    }

    /// <summary>Last change to each log database's hourly totals in the catalog (one query, no log database opened).</summary>
    private async Task<IReadOnlyDictionary<string, DateTimeOffset>> LastActivityAsync(CancellationToken ct)
    {
        var map = new Dictionary<string, DateTimeOffset>(StringComparer.Ordinal);
        try
        {
            await using var db = await catalog.CreateDbContextAsync(ct);
            await using var conn = new NpgsqlConnection(db.Database.GetConnectionString());
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                SELECT t."LogDatabaseName", max(h."UpdatedAtUtc")
                FROM catalog."Tenants" t
                JOIN catalog."TenantLogHourlyTotals" h ON h."TenantId" = t."Id"
                WHERE t."LogDatabaseName" IS NOT NULL
                GROUP BY t."LogDatabaseName"
                """, conn);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                if (!r.IsDBNull(1))
                    map[r.GetString(0)] = r.GetFieldValue<DateTimeOffset>(1);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Without the totals nothing is skipped: every log database is checked as before.
            logger.LogDebug(ex, "Monitoring alerts: could not read catalog log totals; checking every log database.");
            LastChecks.Clear();
        }
        return map;
    }

    /// <summary>
    /// The rule's value over its window ending at <paramref name="now"/>, in the unit of the threshold. Null when a rate
    /// has fewer than <see cref="AlertMetrics.MinRunsForRate"/> runs, or no run has a duration yet.
    /// </summary>
    public static async Task<decimal?> ValueAsync(NpgsqlConnection conn, AlertRule rule, DateTimeOffset now, CancellationToken ct)
    {
        var from = now.AddMinutes(-rule.WindowMinutes);
        if (AlertMetrics.IsRunMetric(rule.Metric))
        {
            await using var cmd = new NpgsqlCommand(
                $"""
                SELECT count(*), count(*) FILTER (WHERE outcome = 'failed'), count(*) FILTER (WHERE outcome = 'review'),
                       percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL),
                       coalesce(sum(credits), 0)
                FROM audit.agent_runs WHERE {MonitoringReader.RunWindow} {(rule.Agent is null ? "" : "AND agent = @agent")}
                """, conn);
            cmd.Parameters.AddWithValue("env", rule.Environment);
            cmd.Parameters.AddWithValue("from", from);
            cmd.Parameters.AddWithValue("to", now);
            if (rule.Agent is not null)
                cmd.Parameters.AddWithValue("agent", rule.Agent);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            await r.ReadAsync(ct);
            long runs = r.GetInt64(0), failed = r.GetInt64(1), review = r.GetInt64(2);
            int? p95 = r.IsDBNull(3) ? null : Convert.ToInt32(r.GetValue(3));
            var credits = Convert.ToDecimal(r.GetValue(4));
            return rule.Metric switch
            {
                AlertMetrics.FailedRuns => failed,
                AlertMetrics.FailureRate => runs >= AlertMetrics.MinRunsForRate ? Math.Round(failed * 100m / runs, 2) : null,
                AlertMetrics.ReviewRate => runs >= AlertMetrics.MinRunsForRate ? Math.Round(review * 100m / runs, 2) : null,
                AlertMetrics.SlowRuns => p95 is { } ms ? Math.Round(ms / 1000m, 2) : null,
                AlertMetrics.Credits => credits,
                _ => null
            };
        }

        var category = rule.Metric switch
        {
            AlertMetrics.FailedSignIns => "sign_in",
            AlertMetrics.SystemFailures => "connector",
            _ => null
        };
        if (category is null)
            return null;
        await using var ev = new NpgsqlCommand(
            """
            SELECT count(*) FROM audit.events
            WHERE environment = @env AND created_at >= @from AND created_at < @to AND category = @category AND result = 'failed'
            """, conn);
        ev.Parameters.AddWithValue("env", rule.Environment);
        ev.Parameters.AddWithValue("from", from);
        ev.Parameters.AddWithValue("to", now);
        ev.Parameters.AddWithValue("category", category);
        return Convert.ToDecimal(await ev.ExecuteScalarAsync(ct));
    }

    private sealed record RuleWithWebhook(AlertRule Rule, string? TeamsWebhook);

    private static async Task<List<RuleWithWebhook>> EnabledRulesAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT id, environment, name, metric, agent, threshold, window_minutes, severity, notify_emails, teams_webhook,
                   enabled, created_by, created_at, updated_at
            FROM audit.alert_rules WHERE enabled ORDER BY created_at
            """, conn);
        var list = new List<RuleWithWebhook>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var webhook = r.IsDBNull(9) ? null : r.GetString(9);
            list.Add(new RuleWithWebhook(new AlertRule(
                r.GetGuid(0), r.GetString(1), r.GetString(2), r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetDecimal(5),
                r.GetInt32(6), r.GetString(7), r.GetFieldValue<string[]>(8), webhook is not null, r.GetBoolean(10),
                r.IsDBNull(11) ? null : r.GetString(11), r.GetFieldValue<DateTimeOffset>(12), r.GetFieldValue<DateTimeOffset>(13)), webhook));
        }
        return list;
    }

    /// <summary>Opens an alert for the rule; null when one is already open (its value is updated instead).</summary>
    private static async Task<Guid?> OpenAsync(NpgsqlConnection conn, RuleWithWebhook rule, decimal value, DateTimeOffset now, CancellationToken ct)
    {
        await using (var update = new NpgsqlCommand(
            "UPDATE audit.alerts SET value = @value WHERE rule_id = @rule AND state IN ('open', 'acknowledged')", conn))
        {
            update.Parameters.AddWithValue("value", value);
            update.Parameters.AddWithValue("rule", rule.Rule.Id);
            if (await update.ExecuteNonQueryAsync(ct) > 0)
                return null;
        }

        var r = rule.Rule;
        await using var insert = new NpgsqlCommand(
            """
            INSERT INTO audit.alerts (rule_id, rule_name, environment, metric, agent, severity, threshold, value, window_minutes, fired_at)
            VALUES (@rule, @name, @env, @metric, @agent, @severity, @threshold, @value, @window, @now)
            ON CONFLICT DO NOTHING
            RETURNING id
            """, conn);
        insert.Parameters.AddWithValue("rule", r.Id);
        insert.Parameters.AddWithValue("name", r.Name);
        insert.Parameters.AddWithValue("env", r.Environment);
        insert.Parameters.AddWithValue("metric", r.Metric);
        insert.Parameters.AddWithValue("agent", (object?)r.Agent ?? DBNull.Value);
        insert.Parameters.AddWithValue("severity", r.Severity);
        insert.Parameters.AddWithValue("threshold", r.Threshold);
        insert.Parameters.AddWithValue("value", value);
        insert.Parameters.AddWithValue("window", r.WindowMinutes);
        insert.Parameters.AddWithValue("now", now);
        return await insert.ExecuteScalarAsync(ct) is Guid id ? id : null;
    }

    private static async Task<bool> ResolveAsync(NpgsqlConnection conn, Guid ruleId, DateTimeOffset now, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            "UPDATE audit.alerts SET state = 'resolved', resolved_at = @now WHERE rule_id = @rule AND state IN ('open', 'acknowledged')", conn);
        cmd.Parameters.AddWithValue("rule", ruleId);
        cmd.Parameters.AddWithValue("now", now);
        return await cmd.ExecuteNonQueryAsync(ct) > 0;
    }

    private static async Task SaveNoticesAsync(NpgsqlConnection conn, Guid alertId, IReadOnlyList<AlertNotice> notices, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("UPDATE audit.alerts SET notified = @n::jsonb WHERE id = @id", conn);
        cmd.Parameters.AddWithValue("id", alertId);
        cmd.Parameters.AddWithValue("n", JsonSerializer.Serialize(notices, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task ExecAsync(NpgsqlConnection conn, string sql, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(sql, conn);
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
