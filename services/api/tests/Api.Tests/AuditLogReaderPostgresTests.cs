using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Audit &amp; Logs PR 5: Settings › Audit &amp; Logs reads. The Postgres tests run only when <c>AB_TEST_PG</c> holds an admin
/// connection string of a TEST server (see <see cref="AuditLogDatabasePostgresTests"/>).
/// </summary>
public class AuditLogReaderPostgresTests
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

    private static AuditLogReader Reader() =>
        new(null!, Microsoft.Extensions.Options.Options.Create(new AuditLogDatabaseOptions { Enabled = true }));

    private static readonly AuditLogSource Dummy = new(Guid.Empty, "app", "");

    // ---------- no database ----------

    [Fact]
    public void Cursor_round_trips_and_rejects_garbage()
    {
        var at = new DateTimeOffset(2026, 12, 14, 10, 30, 15, 123, TimeSpan.Zero);
        var id = Guid.NewGuid();
        Assert.Equal((at, id), AuditLogReader.DecodeCursor(AuditLogReader.EncodeCursor(at, id)));
        Assert.Null(AuditLogReader.DecodeCursor("not a cursor"));
        Assert.Null(AuditLogReader.DecodeCursor(null));
    }

    [Fact]
    public void Time_range_is_required_and_at_most_12_months()
    {
        var now = DateTimeOffset.UtcNow;
        Assert.True(AuditLogsController.TryFilter(Dummy, null, null, null, null, null, null, null, null, null, null, out var f, out _));
        Assert.Equal(7, (int)Math.Round((f.To - f.From).TotalDays)); // default: last 7 days
        Assert.Equal("app", f.Environment);
        Assert.False(AuditLogsController.TryFilter(Dummy, now.AddMonths(-13), now, null, null, null, null, null, null, null, null, out _, out var error));
        Assert.Contains("12 months", error);
        Assert.False(AuditLogsController.TryFilter(Dummy, now, now.AddDays(-1), null, null, null, null, null, null, null, null, out _, out _));
        Assert.True(AuditLogsController.TryFilter(Dummy, null, null, "sandbox", "bogus", "access, users", null, null, null, null, null, out f, out _));
        Assert.Equal("sandbox", f.Environment);
        Assert.Null(f.View);
        Assert.Equal(["access", "users"], f.Categories);
    }

    [Theory]
    [InlineData("plain", "plain")]
    [InlineData("a,b", "\"a,b\"")]
    [InlineData("say \"hi\"", "\"say \"\"hi\"\"\"")]
    [InlineData("=SUM(A1)", "'=SUM(A1)")]
    [InlineData("-1,2", "\"'-1,2\"")]
    public void Csv_quotes_and_stops_formulas(string value, string expected) =>
        Assert.Equal(expected, AuditLogsController.Csv(value));

    [Fact]
    public void Search_wildcards_are_literal() => Assert.Equal("50\\% off\\_x", AuditLogReader.EscapeLike("50% off_x"));

    // ---------- log database ----------

    [Fact]
    public async Task Pages_filters_and_reads_details_read_only()
    {
        if (Admin is null) return;
        await ExecAsync(On("postgres"), File.ReadAllText(Path.Combine(ScriptsDir(), "2026-12-14_audit_log_roles.sql")));
        var name = "log_read_" + Guid.NewGuid().ToString("N")[..12];
        await new LogDatabaseCreator(NullLogger<LogDatabaseCreator>.Instance).EnsureAsync(On("postgres"), name, CancellationToken.None);
        var runId = Guid.NewGuid();
        var eventId = Guid.NewGuid();
        try
        {
            // 120 App events in the last hour (5 sent for review), 3 Sandbox events, one AP run with 2 steps.
            await ExecAsync(On(name), $$"""
                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, result, actor_type, actor_name, source)
                SELECT gen_random_uuid(), 'app', now() - make_interval(secs => g), gen_random_uuid(), 'users', 'user.updated',
                       'Updated user ' || g, CASE WHEN g <= 5 THEN 'review' ELSE 'success' END, 'user', 'Priya', 'api'
                FROM generate_series(1, 119) g;
                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, result, actor_type, actor_name,
                                          agent, agent_kind, run_id, source, changes, context)
                VALUES ('{{eventId}}', 'app', now() - interval '30 minutes', gen_random_uuid(), 'agent', 'agent.run_review',
                        'AP Agent sent INV_100% for review', 'review', 'agent', 'AP Agent', 'AP Agent', 'builtin', '{{runId}}', 'agent',
                        '[{"field":"Tax","old":"1116","new":"1160"}]', '{"note":"x"}');
                INSERT INTO audit.events (id, environment, created_at, tenant_id, category, action, title, actor_type, source)
                SELECT gen_random_uuid(), 'sandbox', now() - interval '1 minute', gen_random_uuid(), 'users', 'x', 'Sandbox ' || g, 'user', 'api'
                FROM generate_series(1, 3) g;
                INSERT INTO audit.agent_runs (run_id, environment, started_at, tenant_id, agent, agent_kind, outcome, outcome_reason, finished_at, steps, credits)
                VALUES ('{{runId}}', 'app', now() - interval '31 minutes', gen_random_uuid(), 'AP Agent', 'builtin', 'review', 'Price 3.3% above PO',
                        now() - interval '30 minutes', 2, 1);
                INSERT INTO audit.agent_run_steps (step_id, environment, started_at, run_id, tenant_id, agent, seq, name, status, summary, evidence)
                VALUES (gen_random_uuid(), 'app', now() - interval '31 minutes', '{{runId}}', gen_random_uuid(), 'AP Agent', 2, 'Match to PO', 'review',
                        'Partially matched', '{"tolerance_pct":2}'),
                       (gen_random_uuid(), 'app', now() - interval '31 minutes', '{{runId}}', gen_random_uuid(), 'AP Agent', 1, 'Read invoice', 'done', null, null);
                """);

            var reader = Reader();
            var source = new AuditLogSource(Guid.NewGuid(), "app", reader.ReaderConnectionString(On(name), On(name)));
            var now = DateTimeOffset.UtcNow;
            var all = new AuditEventFilter(now.AddDays(-1), now.AddMinutes(1), "app");

            // Pages of 50, newest first, no overlaps, no Sandbox rows.
            var seen = new List<AuditEventRow>();
            string? cursor = null;
            var pages = 0;
            do
            {
                var page = await reader.ListAsync(source, all, cursor, CancellationToken.None);
                seen.AddRange(page.Items);
                cursor = page.NextCursor;
                pages++;
            } while (cursor is not null);
            Assert.Equal(3, pages);
            Assert.Equal(120, seen.Count);
            Assert.Equal(120, seen.Select(e => e.Id).Distinct().Count());
            Assert.True(seen.Zip(seen.Skip(1)).All(p => p.First.CreatedAt >= p.Second.CreatedAt));
            Assert.DoesNotContain(seen, e => e.Title.StartsWith("Sandbox"));

            // Views and search ('%' and '_' are literal).
            Assert.Equal(6, (await reader.ListAsync(source, all with { View = "attention" }, null, CancellationToken.None)).Items.Count);
            Assert.Single((await reader.ListAsync(source, all with { View = "ai" }, null, CancellationToken.None)).Items);
            Assert.Single((await reader.ListAsync(source, all with { View = "changes" }, null, CancellationToken.None)).Items);
            Assert.Single((await reader.ListAsync(source, all with { Search = "inv_100%" }, null, CancellationToken.None)).Items);
            Assert.Empty((await reader.ListAsync(source, all with { Search = "inv_1000" }, null, CancellationToken.None)).Items);
            Assert.Equal(3, (await reader.ListAsync(source, all with { Environment = "sandbox" }, null, CancellationToken.None)).Items.Count);
            Assert.Equal("AP Agent", Assert.Single(await reader.RecentAgentsAsync(source, "app", CancellationToken.None)).Name);

            // Tab numbers: same filters, one pass, the view left out.
            var counts = await reader.CountsAsync(source, all with { View = "ai" }, CancellationToken.None);
            Assert.Equal((120L, 1L, 1L, 6L), (counts.All, counts.Ai, counts.Changes, counts.Attention));
            Assert.Equal(1L, (await reader.CountsAsync(source, all with { Search = "inv_100%" }, CancellationToken.None)).All);

            // Popup: changes and context; the run with its steps in order.
            var detail = await reader.GetEventAsync(source, eventId, "app", CancellationToken.None);
            Assert.NotNull(detail);
            Assert.Equal("Tax", detail.Changes!.Value[0].GetProperty("field").GetString());
            Assert.Null(await reader.GetEventAsync(source, eventId, "sandbox", CancellationToken.None));
            var run = await reader.GetRunAsync(source, runId, "app", CancellationToken.None);
            Assert.NotNull(run);
            Assert.Equal("Price 3.3% above PO", run.OutcomeReason);
            Assert.Equal(["Read invoice", "Match to PO"], run.StepList.Select(s => s.Name));
            Assert.Equal(2, run.StepList[1].Evidence!.Value.GetProperty("tolerance_pct").GetInt32());

            // Export and retention.
            var exported = 0;
            await foreach (var _ in reader.ExportAsync(source, all, CancellationToken.None))
                exported++;
            Assert.Equal(120, exported);
            Assert.Contains(await reader.RetentionAsync(source, CancellationToken.None), r => r is { Table: "events", Environment: "app", LiveMonths: 12 });

            // The reader connection can't change anything.
            var denied = await Assert.ThrowsAsync<PostgresException>(() => ExecAsync(source.ConnectionString, "DELETE FROM audit.events"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, denied.SqlState);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await ExecAsync(On("postgres"), $"DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)");
        }
    }
}
