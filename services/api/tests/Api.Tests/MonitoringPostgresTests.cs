using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Dashboard › Monitoring reads. The Postgres test runs only when <c>AB_TEST_PG</c> holds an admin connection string of a
/// TEST server (see <see cref="AuditLogDatabasePostgresTests"/>).
/// </summary>
public class MonitoringPostgresTests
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

    // ---------- no database ----------

    [Theory]
    [InlineData("1h", "5m", 1)]
    [InlineData("24h", "1h", 24)]
    [InlineData("7d", "1h", 24 * 7)]
    [InlineData("30d", "1d", 24 * 30)]
    [InlineData("bogus", "1h", 24)]
    [InlineData(null, "1h", 24)]
    public void Window_steps_and_length(string? range, string step, int hours)
    {
        var now = new DateTimeOffset(2026, 12, 15, 10, 37, 12, TimeSpan.Zero);
        var w = MonitoringWindow.For(range, now);
        Assert.Equal(step, w.Step);
        Assert.Equal(TimeSpan.FromHours(hours), w.Length);
        Assert.True(w.To > now, "the window includes now");
        Assert.True(w.To - now <= TimeSpan.FromDays(1));
    }

    [Fact]
    public void Tiles_sum_points_and_weight_the_average_by_runs()
    {
        var at = DateTimeOffset.UtcNow;
        var tiles = MonitoringReader.Sum(
            [new(at, 1, 1, 0, 0, 1000, 1m, 5), new(at, 3, 1, 1, 1, 3000, 2.5m, 0), new(at, 0, 0, 0, 0, null, 0, 2)], 9000, 4000);
        Assert.Equal((4L, 2L, 1L, 1L, 7L), (tiles.Runs, tiles.Finished, tiles.Review, tiles.Failed, tiles.Events));
        Assert.Equal(2500, tiles.AvgMs); // (1×1000 + 3×3000) / 4
        Assert.Equal(3.5m, tiles.Credits);
        Assert.Equal((9000, 4000), (tiles.SlowestMs, tiles.P95Ms));
    }

    // ---------- log database ----------

    [Fact]
    public async Task Reads_totals_runs_failures_systems_and_sign_ins()
    {
        if (Admin is null) return;
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var name = "log_mon_" + Guid.NewGuid().ToString("N")[..12];
        await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), name, CancellationToken.None);
        var tenant = Guid.NewGuid();
        try
        {
            // Hourly totals: AP Agent 10 runs (2 failed) this hour and 4 runs 2 hours ago; Lead Qualifier 3 runs (1 review);
            // a 6-day-old AP hour (outside 24 hours) and a Sandbox hour. Runs and events of the last hour for the details.
            await ExecAsync(On(name), $$"""
                INSERT INTO audit.totals (grain, bucket, environment, tenant_id, agent, events, agent_runs, finished, sent_for_review, failed, total_ms, slowest_ms, credits)
                VALUES ('hour', date_trunc('hour', now()), 'app', '{{tenant}}', 'AP Agent', 10, 10, 8, 0, 2, 20000, 9000, 10),
                       ('hour', date_trunc('hour', now()) - interval '2 hours', 'app', '{{tenant}}', 'AP Agent', 4, 4, 4, 0, 0, 4000, 1500, 4),
                       ('hour', date_trunc('hour', now()), 'app', '{{tenant}}', 'Lead Qualifier', 3, 3, 2, 1, 0, 3000, 1200, 1.5),
                       ('hour', date_trunc('hour', now()), 'app', '{{tenant}}', '', 25, 0, 0, 0, 0, 0, NULL, 0),
                       ('hour', date_trunc('hour', now()) - interval '6 days', 'app', '{{tenant}}', 'AP Agent', 50, 50, 50, 0, 0, 0, NULL, 0),
                       ('hour', date_trunc('hour', now()), 'sandbox', '{{tenant}}', 'AP Agent', 99, 99, 0, 0, 99, 0, NULL, 0);

                INSERT INTO audit.agent_runs (run_id, environment, started_at, tenant_id, agent, agent_kind, outcome, outcome_reason, error_code, finished_at, duration_ms, credits)
                SELECT gen_random_uuid(), 'app', now() - make_interval(mins => g), '{{tenant}}', 'AP Agent', 'builtin',
                       CASE WHEN g <= 2 THEN 'failed' ELSE 'finished' END,
                       CASE WHEN g = 2 THEN 'Vendor not found' END, CASE WHEN g = 1 THEN 'SAP_TIMEOUT' END,
                       now() - make_interval(mins => g) + interval '1 second', g * 100, 1
                FROM generate_series(1, 20) g;
                INSERT INTO audit.agent_runs (run_id, environment, started_at, tenant_id, agent, agent_kind, agent_version, outcome, finished_at, duration_ms)
                VALUES (gen_random_uuid(), 'app', now() - interval '5 minutes', '{{tenant}}', 'Lead Qualifier', 'builder', 'v3', 'review', now() - interval '4 minutes', 60000),
                       (gen_random_uuid(), 'app', now() - interval '3 minutes', '{{tenant}}', 'AP Agent', 'builtin', NULL, 'running', NULL, NULL);

                -- Steps of two AP runs: "Read invoice" first (avg 3 s), "Look up PO" second (avg 1 s).
                INSERT INTO audit.agent_run_steps (step_id, environment, started_at, run_id, tenant_id, agent, seq, name, status, duration_ms)
                VALUES (gen_random_uuid(), 'app', now() - interval '10 minutes', gen_random_uuid(), '{{tenant}}', 'AP Agent', 2, 'Look up PO', 'done', 1000),
                       (gen_random_uuid(), 'app', now() - interval '10 minutes', gen_random_uuid(), '{{tenant}}', 'AP Agent', 1, 'Read invoice', 'done', 2000),
                       (gen_random_uuid(), 'app', now() - interval '9 minutes', gen_random_uuid(), '{{tenant}}', 'AP Agent', 1, 'Read invoice', 'done', 4000),
                       (gen_random_uuid(), 'app', now() - interval '9 minutes', gen_random_uuid(), '{{tenant}}', 'Lead Qualifier', 1, 'Score lead', 'done', 500);

                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, result, severity, actor_type, actor_name, agent, target_name, duration_ms, source)
                VALUES (gen_random_uuid(), 'app', now() - interval '1 minute', '{{tenant}}', 'agent', 'agent.run_failed', 'AP Agent failed on INV-1: SAP timeout', 'failed', 'warning', 'agent', 'AP Agent', 'AP Agent', 'INV-1', NULL, 'agent'),
                       (gen_random_uuid(), 'app', now() - interval '2 minutes', '{{tenant}}', 'agent', 'agent.run_failed', 'AP Agent failed on INV-2', 'failed', 'warning', 'agent', 'AP Agent', 'AP Agent', 'INV-2', NULL, 'agent'),
                       (gen_random_uuid(), 'app', now() - interval '3 minutes', '{{tenant}}', 'connector', 'connector.call', 'Called SAP', 'success', 'info', 'system', NULL, 'AP Agent', 'SAP', 400, 'api'),
                       (gen_random_uuid(), 'app', now() - interval '4 minutes', '{{tenant}}', 'connector', 'connector.call', 'Called SAP', 'failed', 'error', 'system', NULL, NULL, 'SAP', 30000, 'api'),
                       (gen_random_uuid(), 'app', now() - interval '4 minutes', '{{tenant}}', 'connector', 'connector.call', 'Called QuickBooks', 'success', 'info', 'system', NULL, NULL, 'QuickBooks', 200, 'api'),
                       (gen_random_uuid(), 'app', now() - interval '6 minutes', '{{tenant}}', 'sign_in', 'user.signed_in', 'Signed in', 'success', 'info', 'user', 'Priya', NULL, NULL, NULL, 'api'),
                       (gen_random_uuid(), 'app', now() - interval '6 minutes', '{{tenant}}', 'sign_in', 'user.sign_in_failed', 'Sign-in failed', 'failed', 'warning', 'user', 'Priya', NULL, NULL, NULL, 'api'),
                       (gen_random_uuid(), 'sandbox', now() - interval '1 minute', '{{tenant}}', 'sign_in', 'user.sign_in_failed', 'Sign-in failed', 'failed', 'warning', 'user', 'X', NULL, NULL, NULL, 'api');
                """);

            var reader = new AuditLogReader(null!, Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions { Enabled = true }));
            var source = new AuditLogSource(tenant, "app", reader.ReaderConnectionString(On(name), On(name)));
            var now = DateTimeOffset.UtcNow;

            // 24 hours, from the hourly totals: Sandbox and the 6-day-old hour left out.
            var day = await MonitoringReader.ReadAsync(source, "app", MonitoringWindow.For("24h", now), null, CancellationToken.None);
            Assert.Equal(24, day.Series.Count);
            Assert.Equal((17L, 14L, 1L, 2L), (day.Tiles.Runs, day.Tiles.Finished, day.Tiles.Review, day.Tiles.Failed));
            Assert.Equal(42L, day.Tiles.Events);
            Assert.Equal(15.5m, day.Tiles.Credits);
            Assert.Equal(1588, day.Tiles.AvgMs); // 27,000 ms / 17 runs
            Assert.Equal(13L, day.Series[^1].Runs); // the current hour is the last point
            Assert.Equal(4L, day.Series[^3].Runs);

            // Agents and speed come from the runs; "running" runs are left out.
            var ap = Assert.Single(day.Agents, a => a.Agent == "AP Agent");
            Assert.Equal(("builtin", 20L, 2L), (ap.Kind, ap.Runs, ap.Failed));
            Assert.Equal(2000, ap.SlowestMs);
            Assert.Equal(1900, ap.P95Ms);
            var lq = Assert.Single(day.Agents, a => a.Agent == "Lead Qualifier");
            Assert.Equal(("builder", "v3"), (lq.Kind, lq.Version));
            Assert.Equal(60000, day.Tiles.SlowestMs);

            // Failures: causes (error code first, then the reason) and the newest failed runs as list entries.
            Assert.Equal(["SAP_TIMEOUT", "Vendor not found"], day.FailureCauses.Select(c => c.Cause).Order());
            Assert.Equal(["INV-1", "INV-2"], day.LatestFailures.Select(f => f.TargetName));

            // Connected systems and sign-ins (App only).
            var sap = Assert.Single(day.Systems, s => s.System == "SAP");
            Assert.Equal((2L, 1L), (sap.Calls, sap.Failed));
            Assert.NotNull(sap.LastFailedAt);
            Assert.Equal(["AP Agent"], sap.Agents!);
            Assert.Empty(Assert.Single(day.Systems, s => s.System == "QuickBooks").Agents!);

            // Runs by agent (one line each, same points as the series), the slowest 5% per point, and the busiest
            // agent's steps in the order they run.
            Assert.NotNull(day.AgentSeries);
            Assert.All(day.AgentSeries!, a => Assert.Equal(24, a.Runs.Count));
            Assert.Equal(20L, day.AgentSeries!.Single(a => a.Agent == "AP Agent").Runs.Sum());
            Assert.Equal(1L, day.AgentSeries!.Single(a => a.Agent == "Lead Qualifier").Runs.Sum());
            Assert.Contains(day.Series, p => p.P95Ms is not null);
            Assert.Equal("AP Agent", day.StepsAgent);
            Assert.Equal([("Read invoice", 2L, 3000), ("Look up PO", 1L, 1000)],
                day.Steps!.Select(s => (s.Name, s.Runs, s.AvgMs ?? 0)));
            Assert.Equal((1L, 1L), (day.SignIns.Sum(p => p.Succeeded), day.SignIns.Sum(p => p.Failed)));
            Assert.Contains(day.Categories, c => c is { Category: "connector", Events: 3 });

            // One agent: totals, runs and failures narrow to it.
            var lead = await MonitoringReader.ReadAsync(source, "app", MonitoringWindow.For("24h", now), "Lead Qualifier", CancellationToken.None);
            Assert.Equal((3L, 1L, 0L), (lead.Tiles.Runs, lead.Tiles.Review, lead.Tiles.Failed));
            Assert.Empty(lead.LatestFailures);
            Assert.Single(lead.Agents);
            Assert.Equal("Lead Qualifier", lead.StepsAgent);
            Assert.Equal("Score lead", Assert.Single(lead.Steps!).Name);

            // 7 days reaches the 6-day-old hour.
            var week = await MonitoringReader.ReadAsync(source, "app", MonitoringWindow.For("7d", now), null, CancellationToken.None);
            Assert.Equal(168, week.Series.Count);
            Assert.Equal(67L, week.Tiles.Runs);

            // Last hour: 5-minute points read from the runs themselves (21 finished runs, the running one left out).
            var hour = await MonitoringReader.ReadAsync(source, "app", MonitoringWindow.For("1h", now), null, CancellationToken.None);
            Assert.Equal(12, hour.Series.Count);
            Assert.Equal((21L, 2L, 1L), (hour.Tiles.Runs, hour.Tiles.Failed, hour.Tiles.Review));
            Assert.Equal(7L, hour.Tiles.Events);
            Assert.Equal(1L, hour.Running); // the AP run started 3 minutes ago
            Assert.Equal(0L, lead.Running);

            // Sandbox has its own numbers.
            var sandbox = await MonitoringReader.ReadAsync(source, "sandbox", MonitoringWindow.For("24h", now), null, CancellationToken.None);
            Assert.Equal(99L, sandbox.Tiles.Failed);
            Assert.Equal(1L, sandbox.SignIns.Sum(p => p.Failed));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }
}
