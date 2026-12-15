using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Monitoring alerts: rule checks, the alert job and the log database grants. The Postgres test runs only when
/// <c>AB_TEST_PG</c> holds an admin connection string of a TEST server (see <see cref="AuditLogDatabasePostgresTests"/>).
/// </summary>
public class MonitoringAlertsPostgresTests
{
    private static readonly string? Admin = Environment.GetEnvironmentVariable("AB_TEST_PG");

    private static string ScriptsDir([System.Runtime.CompilerServices.CallerFilePath] string file = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(file)!, "..", "..", "scripts"));

    private static string On(string database) => new NpgsqlConnectionStringBuilder(Admin!) { Database = database }.ConnectionString;

    private static async Task ExecAsync(string connectionString, string sql)
    {
        await using var c = new NpgsqlConnection(connectionString);
        await c.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    private static AlertRuleInput Rule(string metric, decimal threshold, string? agent = null, int window = 60) =>
        new($"{metric} rule", metric, agent, threshold, window, "warning", [], null);

    // ---------- no database ----------

    [Fact]
    public void Validate_cleans_a_good_rule()
    {
        var (rule, error) = AlertStore.Validate(
            new AlertRuleInput("  Too many failures ", "FAILED_RUNS", " AP Agent ", 5.555m, 60, "CRITICAL",
                ["ops@acme.com", " OPS@acme.com", ""], "https://acme.webhook.office.com/webhookb2/abc"), "app");
        Assert.Null(error);
        Assert.Equal(("Too many failures", "failed_runs", "AP Agent", 5.56m, "critical", "app"),
            (rule!.Name, rule.Metric, rule.Agent, rule.Threshold, rule.Severity, rule.Environment));
        Assert.Equal(["ops@acme.com"], rule.NotifyEmails!);
    }

    [Theory]
    [InlineData("", "failed_runs", 5, 60, null, null, "name")]
    [InlineData("R", "cpu", 5, 60, null, null, "watches")]
    [InlineData("R", "failed_runs", 0, 60, null, null, "more than 0")]
    [InlineData("R", "failure_rate", 101, 60, null, null, "percentage")]
    [InlineData("R", "failed_runs", 5, 30, null, null, "window")]
    [InlineData("R", "failed_runs", 5, 60, "not-an-email", null, "email address")]
    [InlineData("R", "failed_runs", 5, 60, null, "http://acme.webhook.office.com/x", "Teams")]
    [InlineData("R", "failed_runs", 5, 60, null, "https://evil.example.com/webhook.office.com", "Teams")]
    public void Validate_refuses(string name, string metric, int threshold, int window, string? email, string? teams, string expected)
    {
        var (rule, error) = AlertStore.Validate(
            new AlertRuleInput(name, metric, null, threshold, window, null, email is null ? [] : [email], teams), "app");
        Assert.Null(rule);
        Assert.Contains(expected, error);
    }

    [Theory]
    [InlineData("https://acme.webhook.office.com/webhookb2/a@b/IncomingWebhook/c/d", true)]
    [InlineData("https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=x", true)]
    [InlineData("https://default123.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x", true)]
    [InlineData("https://acme.webhook.office.com:8443/x", false)]
    [InlineData("https://user:pw@acme.webhook.office.com/x", false)]
    [InlineData("https://webhook.office.com.evil.com/x", false)]
    [InlineData("https://127.0.0.1/x", false)]
    public void Only_Microsoft_webhook_hosts(string url, bool ok) => Assert.Equal(ok, AlertStore.IsTeamsWebhook(url));

    [Fact]
    public void A_run_metric_keeps_its_agent_and_an_event_metric_drops_it()
    {
        Assert.Equal("AP", AlertStore.Validate(Rule(AlertMetrics.Credits, 10, "AP"), "app").Rule!.Agent);
        Assert.Null(AlertStore.Validate(Rule(AlertMetrics.FailedSignIns, 10, "AP"), "app").Rule!.Agent);
    }

    [Fact]
    public void Notification_text_reads_well()
    {
        var rule = new AlertRule(Guid.NewGuid(), "sandbox", "AP failing", AlertMetrics.FailureRate, "AP Agent", 20, 60, "critical", [], false,
            true, null, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        var n = new AlertNotification("Acme", rule, 33.3m, DateTimeOffset.UtcNow);
        Assert.Equal("Critical: AP failing", n.Title);
        Assert.Equal("Failure rate is 33.3% in the last hour (alert at 20%). AP Agent, Sandbox.", n.Text);
        Assert.Contains("[Test] ", (n with { Test = true }).Title);
        Assert.DoesNotContain("<script>", AlertNotifier.EmailHtml(n with { CustomerName = "<script>" }, "https://x"));
    }

    // ---------- log database ----------

    private sealed class RecordingNotifier : IAlertNotifier
    {
        public List<(AlertNotification Alert, string? Teams)> Sent { get; } = [];

        public Task<IReadOnlyList<AlertNotice>> NotifyAsync(AlertNotification alert, string? teamsWebhook, CancellationToken ct)
        {
            Sent.Add((alert, teamsWebhook));
            IReadOnlyList<AlertNotice> notices = alert.Rule.NotifyEmails.Select(e => new AlertNotice("email", e, true)).ToList();
            return Task.FromResult(notices);
        }
    }

    [Fact]
    public async Task Fires_once_notifies_resolves_and_keeps_the_writer_to_its_columns()
    {
        if (Admin is null) return;
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var name = "log_alert_" + Guid.NewGuid().ToString("N")[..12];
        await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), name, CancellationToken.None);
        var tenant = Guid.NewGuid();
        var writer = new NpgsqlConnectionStringBuilder(On(name)) { Options = "-c role=ezofis_log_writer" }.ConnectionString;
        var reader = new NpgsqlConnectionStringBuilder(On(name)) { Options = "-c role=ezofis_log_reader" }.ConnectionString;
        try
        {
            // The script for existing log databases runs on top of the new schema without errors.
            await ExecAsync(On(name), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-15_audit_log_alerts.sql")));

            // AP Agent: 20 runs in the last 20 minutes, 2 failed, 100..2000 ms. Lead Qualifier: 1 run sent for review.
            // 3 failed sign-ins and 1 good one.
            await ExecAsync(On(name), $$"""
                INSERT INTO audit.agent_runs (run_id, environment, started_at, tenant_id, agent, agent_kind, outcome, finished_at, duration_ms, credits)
                SELECT gen_random_uuid(), 'app', now() - make_interval(mins => g), '{{tenant}}', 'AP Agent', 'builtin',
                       CASE WHEN g <= 2 THEN 'failed' ELSE 'finished' END, now() - make_interval(mins => g) + interval '1 second', g * 100, 1
                FROM generate_series(1, 20) g;
                INSERT INTO audit.agent_runs (run_id, environment, started_at, tenant_id, agent, agent_kind, outcome, finished_at, duration_ms)
                VALUES (gen_random_uuid(), 'app', now() - interval '5 minutes', '{{tenant}}', 'Lead Qualifier', 'builder', 'review', now() - interval '4 minutes', 1000);
                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, result, actor_type, source)
                SELECT gen_random_uuid(), 'app', now() - make_interval(mins => g), '{{tenant}}', 'sign_in', 'user.sign_in', 'Signed in',
                       CASE WHEN g <= 3 THEN 'failed' ELSE 'success' END, 'user', 'api'
                FROM generate_series(1, 4) g;
                """);

            var failed = await AlertStore.CreateRuleAsync(writer,
                AlertStore.Validate(Rule(AlertMetrics.FailedRuns, 2, "AP Agent") with
                {
                    NotifyEmails = ["ops@acme.com"], TeamsWebhook = "https://acme.webhook.office.com/webhookb2/x"
                }, "app").Rule!, "admin@acme.com", CancellationToken.None);
            var rate = await AlertStore.CreateRuleAsync(writer, AlertStore.Validate(Rule(AlertMetrics.FailureRate, 50), "app").Rule!, null, CancellationToken.None);
            var slow = await AlertStore.CreateRuleAsync(writer, AlertStore.Validate(Rule(AlertMetrics.SlowRuns, 1.5m, "AP Agent"), "app").Rule!, null, CancellationToken.None);
            var signIns = await AlertStore.CreateRuleAsync(writer, AlertStore.Validate(Rule(AlertMetrics.FailedSignIns, 3), "app").Rule!, null, CancellationToken.None);
            var sandbox = await AlertStore.CreateRuleAsync(writer, AlertStore.Validate(Rule(AlertMetrics.FailedRuns, 1) with { Environment = "sandbox" }, "app").Rule!, null, CancellationToken.None);

            // Rules are listed per environment; the Teams address is never read back.
            var appRules = await AlertStore.ListRulesAsync(reader, "app", CancellationToken.None);
            Assert.Equal(4, appRules!.Count);
            Assert.True(appRules.Single(r => r.Id == failed.Id).HasTeamsWebhook);
            Assert.Equal("admin@acme.com", failed.CreatedBy);
            Assert.Single((await AlertStore.ListRulesAsync(reader, "sandbox", CancellationToken.None))!);

            // Values: 2 failed AP runs, 9.52% failure rate (2 of 21), AP slowest 5% = 1.9 s, 3 failed sign-ins.
            await using (var conn = new NpgsqlConnection(On(name)))
            {
                await conn.OpenAsync();
                var now = DateTimeOffset.UtcNow;
                Assert.Equal(2m, await AlertCheckJob.ValueAsync(conn, failed, now, CancellationToken.None));
                Assert.Equal(9.52m, await AlertCheckJob.ValueAsync(conn, rate, now, CancellationToken.None));
                Assert.Equal(1.9m, await AlertCheckJob.ValueAsync(conn, slow, now, CancellationToken.None));
                Assert.Equal(3m, await AlertCheckJob.ValueAsync(conn, signIns, now, CancellationToken.None));
                Assert.Equal(0m, await AlertCheckJob.ValueAsync(conn, sandbox, now, CancellationToken.None));
                // A rate needs at least 5 runs: Lead Qualifier has 1.
                Assert.Null(await AlertCheckJob.ValueAsync(conn, rate with { Agent = "Lead Qualifier" }, now, CancellationToken.None));
            }

            var notifier = new RecordingNotifier();
            var job = new AlertCheckJob(null!, notifier, Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions()), NullLogger<AlertCheckJob>.Instance);
            var target = new LogDatabaseTarget(name, On(name), "Acme");

            var first = await job.CheckAsync(target, DateTimeOffset.UtcNow, CancellationToken.None);
            Assert.Equal(5, first.Rules);
            Assert.Equal(new[] { failed.Name, slow.Name, signIns.Name }.Order(), first.Fired.Order());
            Assert.Equal(3, notifier.Sent.Count);
            var sentFailed = notifier.Sent.Single(s => s.Alert.Rule.Id == failed.Id);
            Assert.Equal(("https://acme.webhook.office.com/webhookb2/x", "Acme", 2m), (sentFailed.Teams, sentFailed.Alert.CustomerName, sentFailed.Alert.Value));

            // Still over the threshold: no second alert, no second message.
            var second = await job.CheckAsync(target, DateTimeOffset.UtcNow, CancellationToken.None);
            Assert.Empty(second.Fired);
            Assert.Equal(3, notifier.Sent.Count);

            var alerts = await AlertStore.ListAlertsAsync(reader, "app", 100, CancellationToken.None);
            Assert.Equal(3, alerts!.Count);
            Assert.All(alerts, a => Assert.Equal("open", a.State));
            Assert.Equal([new AlertNotice("email", "ops@acme.com", true)], alerts.Single(a => a.RuleId == failed.Id).Notified);
            await using (var conn = new NpgsqlConnection(reader))
            {
                await conn.OpenAsync();
                Assert.Equal(3, await AlertStore.CountOpenAsync(conn, "app", CancellationToken.None));
                Assert.Equal(0, await AlertStore.CountOpenAsync(conn, "sandbox", CancellationToken.None));
            }

            // Acknowledge: once only, and only state / who / when.
            var signInAlert = alerts.Single(a => a.RuleId == signIns.Id);
            Assert.True(await AlertStore.AcknowledgeAsync(writer, signInAlert.Id, "app", "admin@acme.com", CancellationToken.None));
            Assert.False(await AlertStore.AcknowledgeAsync(writer, signInAlert.Id, "app", "admin@acme.com", CancellationToken.None));
            var denied = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(writer, "UPDATE audit.alerts SET value = 0"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, denied.SqlState);
            denied = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(reader, "DELETE FROM audit.alert_rules"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, denied.SqlState);

            // Back under the threshold (the failed sign-ins are gone), a rule turned off, a rule deleted: all resolved.
            await ExecAsync(On(name), "DELETE FROM audit.events WHERE category = 'sign_in' AND result = 'failed'");
            var off = AlertStore.Validate(Rule(AlertMetrics.SlowRuns, 1.5m, "AP Agent") with { Enabled = false }, "app").Rule!;
            Assert.NotNull(await AlertStore.UpdateRuleAsync(writer, slow.Id, off, CancellationToken.None));
            Assert.True(await AlertStore.DeleteRuleAsync(writer, failed.Id, "app", CancellationToken.None));
            Assert.False(await AlertStore.DeleteRuleAsync(writer, sandbox.Id, "app", CancellationToken.None)); // other environment

            var third = await job.CheckAsync(target, DateTimeOffset.UtcNow, CancellationToken.None);
            Assert.Equal([signIns.Name], third.Resolved);
            alerts = await AlertStore.ListAlertsAsync(reader, "app", 100, CancellationToken.None);
            Assert.All(alerts!, a => Assert.Equal("resolved", a.State));
            Assert.Equal("admin@acme.com", alerts!.Single(a => a.RuleId == signIns.Id).AcknowledgedBy);
            Assert.Equal(failed.Name, alerts!.Single(a => a.RuleId == failed.Id).RuleName); // kept after the rule is gone

            // Updating keeps the saved Teams address unless one is given; "" removes it.
            var keep = await AlertStore.UpdateRuleAsync(writer, signIns.Id,
                AlertStore.Validate(Rule(AlertMetrics.FailedSignIns, 3) with { TeamsWebhook = "https://a.webhook.office.com/x" }, "app").Rule!, CancellationToken.None);
            Assert.True(keep!.HasTeamsWebhook);
            keep = await AlertStore.UpdateRuleAsync(writer, signIns.Id, AlertStore.Validate(Rule(AlertMetrics.FailedSignIns, 3), "app").Rule!, CancellationToken.None);
            Assert.True(keep!.HasTeamsWebhook);
            keep = await AlertStore.UpdateRuleAsync(writer, signIns.Id,
                AlertStore.Validate(Rule(AlertMetrics.FailedSignIns, 3) with { TeamsWebhook = "" }, "app").Rule!, CancellationToken.None);
            Assert.False(keep!.HasTeamsWebhook);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }

    [Fact]
    public async Task A_log_database_without_the_alert_tables_is_skipped_and_reads_as_not_ready()
    {
        if (Admin is null) return;
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var name = "log_alert_" + Guid.NewGuid().ToString("N")[..12];
        await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), name, CancellationToken.None);
        try
        {
            await ExecAsync(On(name), "SET ROLE ezofis_log_owner; DROP TABLE audit.alerts; DROP TABLE audit.alert_rules;");
            var reader = new NpgsqlConnectionStringBuilder(On(name)) { Options = "-c role=ezofis_log_reader" }.ConnectionString;
            Assert.Null(await AlertStore.ListRulesAsync(reader, "app", CancellationToken.None));
            Assert.Null(await AlertStore.ListAlertsAsync(reader, "app", 10, CancellationToken.None));
            var job = new AlertCheckJob(null!, new RecordingNotifier(), Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions()), NullLogger<AlertCheckJob>.Instance);
            Assert.True((await job.CheckAsync(new LogDatabaseTarget(name, On(name), "Acme"), DateTimeOffset.UtcNow, CancellationToken.None)).Skipped);
            var snapshot = await MonitoringReader.ReadAsync(new AuditLogSource(Guid.NewGuid(), "app", reader), "app",
                MonitoringWindow.For("24h", DateTimeOffset.UtcNow), null, CancellationToken.None);
            Assert.Null(snapshot.OpenAlerts);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }
}
