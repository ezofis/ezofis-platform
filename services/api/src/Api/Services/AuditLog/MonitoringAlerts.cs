using System.Globalization;
using System.Net.Mail;
using Npgsql;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>What an alert rule watches. Rates are percentages; <c>slow_runs</c> is the slowest 5% of runs in seconds.</summary>
public static class AlertMetrics
{
    public const string FailedRuns = "failed_runs";
    public const string FailureRate = "failure_rate";
    public const string ReviewRate = "review_rate";
    public const string SlowRuns = "slow_runs";
    public const string Credits = "credits";
    public const string FailedSignIns = "failed_sign_ins";
    public const string SystemFailures = "system_failures";

    public static readonly string[] All = [FailedRuns, FailureRate, ReviewRate, SlowRuns, Credits, FailedSignIns, SystemFailures];

    /// <summary>Metrics read from agent runs: they can be narrowed to one agent.</summary>
    public static bool IsRunMetric(string metric) => metric is FailedRuns or FailureRate or ReviewRate or SlowRuns or Credits;

    public static bool IsRate(string metric) => metric is FailureRate or ReviewRate;

    /// <summary>Rates need this many finished runs in the window, so one failed run out of two does not page anyone.</summary>
    public const int MinRunsForRate = 5;

    public static readonly int[] Windows = [15, 60, 360, 1440];

    /// <summary>"Failed runs", "Failure rate" … for emails and Teams.</summary>
    public static string Label(string metric) => metric switch
    {
        FailedRuns => "Failed runs",
        FailureRate => "Failure rate",
        ReviewRate => "Runs sent for review",
        SlowRuns => "Slowest 5% of runs",
        Credits => "Credits used",
        FailedSignIns => "Failed sign-ins",
        SystemFailures => "Failed calls to connected systems",
        _ => metric
    };

    /// <summary>A value with its unit: "7", "12%", "42 s", "15.5".</summary>
    public static string Format(string metric, decimal value)
    {
        var n = value.ToString(value == Math.Round(value) ? "0" : "0.##", CultureInfo.InvariantCulture);
        return metric switch
        {
            FailureRate or ReviewRate => n + "%",
            SlowRuns => n + " s",
            _ => n
        };
    }

    public static string WindowText(int minutes) => minutes switch
    {
        < 60 => $"{minutes} minutes",
        60 => "hour",
        < 1440 => $"{minutes / 60} hours",
        1440 => "24 hours",
        _ => $"{minutes / 60} hours"
    };
}

public sealed record AlertRule(
    Guid Id, string Environment, string Name, string Metric, string? Agent, decimal Threshold, int WindowMinutes,
    string Severity, IReadOnlyList<string> NotifyEmails, bool HasTeamsWebhook, bool Enabled, string? CreatedBy,
    DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt);

/// <summary>
/// A rule as the page sends it. <see cref="TeamsWebhook"/>: null keeps the saved one (on update), "" removes it.
/// </summary>
public sealed record AlertRuleInput(
    string? Name, string? Metric, string? Agent, decimal Threshold, int WindowMinutes, string? Severity,
    IReadOnlyList<string>? NotifyEmails, string? TeamsWebhook, bool Enabled = true, string? Environment = null);

public sealed record AlertRow(
    Guid Id, Guid? RuleId, string RuleName, string Environment, string Metric, string? Agent, string Severity,
    decimal Threshold, decimal Value, int WindowMinutes, string State, DateTimeOffset FiredAt, DateTimeOffset? AcknowledgedAt,
    string? AcknowledgedBy, DateTimeOffset? ResolvedAt, IReadOnlyList<AlertNotice> Notified);

public sealed record AlertNotice(string Channel, string To, bool Ok);

/// <summary>Alert rules and alerts in the customer's log database: rules are written as <c>ezofis_log_writer</c>, read as reader.</summary>
public static class AlertStore
{
    public const int MaxRules = 50;
    public const int MaxEmails = 10;
    private const string MissingTables = "42P01"; // undefined_table: scripts/2026-12-15_audit_log_alerts.sql not run yet

    /// <summary>The cleaned rule, or the reason it can't be saved.</summary>
    public static (AlertRuleInput? Rule, string? Error) Validate(AlertRuleInput input, string defaultEnvironment)
    {
        var name = input.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 200)
            return (null, "Give the rule a name (at most 200 characters).");
        var metric = input.Metric?.Trim().ToLowerInvariant();
        if (metric is null || !AlertMetrics.All.Contains(metric))
            return (null, "Choose what the rule watches.");
        if (input.Threshold <= 0 || input.Threshold > 1_000_000_000m)
            return (null, "The threshold must be more than 0.");
        if (AlertMetrics.IsRate(metric) && input.Threshold > 100)
            return (null, "A rate threshold is a percentage: at most 100.");
        if (!AlertMetrics.Windows.Contains(input.WindowMinutes))
            return (null, "The window must be 15 minutes, 1 hour, 6 hours or 24 hours.");
        var severity = input.Severity?.Trim().ToLowerInvariant() is "critical" ? "critical" : "warning";
        var env = input.Environment?.Trim().ToLowerInvariant() is "app" or "sandbox" ? input.Environment.Trim().ToLowerInvariant() : defaultEnvironment;
        var agent = AlertMetrics.IsRunMetric(metric) && !string.IsNullOrWhiteSpace(input.Agent) ? input.Agent.Trim() : null;
        if (agent is { Length: > 128 })
            return (null, "The agent name is too long.");

        var emails = new List<string>();
        foreach (var raw in input.NotifyEmails ?? [])
        {
            var e = raw?.Trim();
            if (string.IsNullOrEmpty(e))
                continue;
            if (e.Length > 254 || !MailAddress.TryCreate(e, out var parsed) || parsed.Address != e)
                return (null, $"\"{e}\" is not an email address.");
            if (!emails.Contains(e, StringComparer.OrdinalIgnoreCase))
                emails.Add(e);
        }
        if (emails.Count > MaxEmails)
            return (null, $"At most {MaxEmails} email addresses.");

        var teams = input.TeamsWebhook?.Trim();
        if (!string.IsNullOrEmpty(teams) && !IsTeamsWebhook(teams))
            return (null, "The Teams address must be an https incoming-webhook or Workflows URL from Microsoft Teams.");

        return (input with
        {
            Name = name, Metric = metric, Agent = agent, Severity = severity, NotifyEmails = emails, TeamsWebhook = teams,
            Environment = env, Threshold = Math.Round(input.Threshold, 2)
        }, null);
    }

    /// <summary>Only Microsoft's webhook hosts, over https: the alert job posts to this address from the server.</summary>
    public static bool IsTeamsWebhook(string url)
    {
        if (url.Length > 2000 || !Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps
            || !u.IsDefaultPort || !string.IsNullOrEmpty(u.UserInfo))
            return false;
        var host = u.IdnHost.ToLowerInvariant();
        return host.EndsWith(".webhook.office.com", StringComparison.Ordinal)
               || host.EndsWith(".logic.azure.com", StringComparison.Ordinal)
               || host.EndsWith(".api.powerplatform.com", StringComparison.Ordinal);
    }

    // ---------------------------------------------------------------- rules

    private const string RuleColumns =
        "id, environment, name, metric, agent, threshold, window_minutes, severity, notify_emails, teams_webhook IS NOT NULL, " +
        "enabled, created_by, created_at, updated_at";

    /// <summary>Null when the alert tables are not in this log database yet.</summary>
    public static async Task<IReadOnlyList<AlertRule>?> ListRulesAsync(string connectionString, string environment, CancellationToken ct)
    {
        try
        {
            await using var conn = new NpgsqlConnection(connectionString);
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                $"SELECT {RuleColumns} FROM audit.alert_rules WHERE environment = @env ORDER BY name, created_at", conn);
            cmd.Parameters.AddWithValue("env", environment);
            var list = new List<AlertRule>();
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                list.Add(ReadRule(r));
            return list;
        }
        catch (PostgresException ex) when (ex.SqlState == MissingTables)
        {
            return null;
        }
    }

    public static async Task<AlertRule> CreateRuleAsync(string writerConnectionString, AlertRuleInput rule, string? createdBy, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(writerConnectionString);
        await conn.OpenAsync(ct);
        await using (var count = new NpgsqlCommand("SELECT count(*) FROM audit.alert_rules", conn))
            if ((long)(await count.ExecuteScalarAsync(ct))! >= MaxRules)
                throw new InvalidOperationException($"At most {MaxRules} alert rules.");
        await using var cmd = new NpgsqlCommand(
            $"""
            INSERT INTO audit.alert_rules (environment, name, metric, agent, threshold, window_minutes, severity, notify_emails,
                                           teams_webhook, enabled, created_by)
            VALUES (@env, @name, @metric, @agent, @threshold, @window, @severity, @emails, @teams, @enabled, @by)
            RETURNING {RuleColumns}
            """, conn);
        AddRule(cmd, rule);
        cmd.Parameters.AddWithValue("teams", string.IsNullOrEmpty(rule.TeamsWebhook) ? DBNull.Value : rule.TeamsWebhook);
        cmd.Parameters.AddWithValue("by", (object?)createdBy ?? DBNull.Value);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        await r.ReadAsync(ct);
        return ReadRule(r);
    }

    /// <summary>Null when there is no such rule in this environment.</summary>
    public static async Task<AlertRule?> UpdateRuleAsync(string writerConnectionString, Guid id, AlertRuleInput rule, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(writerConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            $"""
            UPDATE audit.alert_rules SET name = @name, metric = @metric, agent = @agent, threshold = @threshold,
                   window_minutes = @window, severity = @severity, notify_emails = @emails, enabled = @enabled,
                   teams_webhook = CASE WHEN @keepTeams THEN teams_webhook ELSE @teams END, updated_at = now()
            WHERE id = @id AND environment = @env
            RETURNING {RuleColumns}
            """, conn);
        AddRule(cmd, rule);
        cmd.Parameters.AddWithValue("id", id);
        cmd.Parameters.AddWithValue("keepTeams", rule.TeamsWebhook is null);
        cmd.Parameters.AddWithValue("teams", string.IsNullOrEmpty(rule.TeamsWebhook) ? DBNull.Value : rule.TeamsWebhook);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        return await r.ReadAsync(ct) ? ReadRule(r) : null;
    }

    public static async Task<bool> DeleteRuleAsync(string writerConnectionString, Guid id, string environment, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(writerConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand("DELETE FROM audit.alert_rules WHERE id = @id AND environment = @env", conn);
        cmd.Parameters.AddWithValue("id", id);
        cmd.Parameters.AddWithValue("env", environment);
        return await cmd.ExecuteNonQueryAsync(ct) > 0;
    }

    /// <summary>The rule's Teams address, for a test message only (never returned to the page).</summary>
    internal static async Task<string?> TeamsWebhookAsync(string writerConnectionString, Guid id, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(writerConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand("SELECT teams_webhook FROM audit.alert_rules WHERE id = @id", conn);
        cmd.Parameters.AddWithValue("id", id);
        return await cmd.ExecuteScalarAsync(ct) as string;
    }

    private static void AddRule(NpgsqlCommand cmd, AlertRuleInput rule)
    {
        cmd.Parameters.AddWithValue("env", rule.Environment!);
        cmd.Parameters.AddWithValue("name", rule.Name!);
        cmd.Parameters.AddWithValue("metric", rule.Metric!);
        cmd.Parameters.AddWithValue("agent", (object?)rule.Agent ?? DBNull.Value);
        cmd.Parameters.AddWithValue("threshold", rule.Threshold);
        cmd.Parameters.AddWithValue("window", rule.WindowMinutes);
        cmd.Parameters.AddWithValue("severity", rule.Severity!);
        cmd.Parameters.AddWithValue("emails", (rule.NotifyEmails ?? []).ToArray());
        cmd.Parameters.AddWithValue("enabled", rule.Enabled);
    }

    private static AlertRule ReadRule(NpgsqlDataReader r) => new(
        r.GetGuid(0), r.GetString(1), r.GetString(2), r.GetString(3), AuditLogReader.Str(r, 4), r.GetDecimal(5), r.GetInt32(6),
        r.GetString(7), r.GetFieldValue<string[]>(8), r.GetBoolean(9), r.GetBoolean(10), AuditLogReader.Str(r, 11),
        r.GetFieldValue<DateTimeOffset>(12), r.GetFieldValue<DateTimeOffset>(13));

    // ---------------------------------------------------------------- alerts

    /// <summary>Open and acknowledged alerts first, then the latest resolved ones. Null when the tables are missing.</summary>
    public static async Task<IReadOnlyList<AlertRow>?> ListAlertsAsync(string connectionString, string environment, int limit, CancellationToken ct)
    {
        try
        {
            await using var conn = new NpgsqlConnection(connectionString);
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                $"""
                SELECT id, rule_id, rule_name, environment, metric, agent, severity, threshold, value, window_minutes, state,
                       fired_at, acknowledged_at, acknowledged_by, resolved_at, notified::text
                FROM audit.alerts WHERE environment = @env
                ORDER BY (state = 'resolved'), fired_at DESC LIMIT {Math.Clamp(limit, 1, 200)}
                """, conn);
            cmd.Parameters.AddWithValue("env", environment);
            var list = new List<AlertRow>();
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                list.Add(new AlertRow(r.GetGuid(0), r.IsDBNull(1) ? null : r.GetGuid(1), r.GetString(2), r.GetString(3), r.GetString(4),
                    AuditLogReader.Str(r, 5), r.GetString(6), r.GetDecimal(7), r.GetDecimal(8), r.GetInt32(9), r.GetString(10),
                    r.GetFieldValue<DateTimeOffset>(11), r.IsDBNull(12) ? null : r.GetFieldValue<DateTimeOffset>(12),
                    AuditLogReader.Str(r, 13), r.IsDBNull(14) ? null : r.GetFieldValue<DateTimeOffset>(14), Notices(AuditLogReader.Str(r, 15))));
            return list;
        }
        catch (PostgresException ex) when (ex.SqlState == MissingTables)
        {
            return null;
        }
    }

    /// <summary>Open alerts of one environment; null when the tables are missing.</summary>
    public static async Task<int?> CountOpenAsync(NpgsqlConnection conn, string environment, CancellationToken ct)
    {
        await using var check = new NpgsqlCommand("SELECT to_regclass('audit.alerts') IS NOT NULL", conn);
        if (await check.ExecuteScalarAsync(ct) is not true)
            return null;
        await using var cmd = new NpgsqlCommand("SELECT count(*) FROM audit.alerts WHERE environment = @env AND state = 'open'", conn);
        cmd.Parameters.AddWithValue("env", environment);
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(ct));
    }

    public static async Task<bool> AcknowledgeAsync(string writerConnectionString, Guid id, string environment, string? by, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(writerConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE audit.alerts SET state = 'acknowledged', acknowledged_at = now(), acknowledged_by = @by
            WHERE id = @id AND environment = @env AND state = 'open'
            """, conn);
        cmd.Parameters.AddWithValue("id", id);
        cmd.Parameters.AddWithValue("env", environment);
        cmd.Parameters.AddWithValue("by", (object?)by ?? DBNull.Value);
        return await cmd.ExecuteNonQueryAsync(ct) > 0;
    }

    private static IReadOnlyList<AlertNotice> Notices(string? json)
    {
        if (string.IsNullOrEmpty(json))
            return [];
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<List<AlertNotice>>(json,
                new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web)) ?? [];
        }
        catch (System.Text.Json.JsonException)
        {
            return [];
        }
    }
}
