using Npgsql;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>Time window of Dashboard › Monitoring: last hour (5-minute points), 24 hours and 7 days (hourly), 30 days (daily).</summary>
public sealed record MonitoringWindow(string Range, DateTimeOffset From, DateTimeOffset To, string Step)
{
    public static readonly string[] Ranges = ["1h", "24h", "7d", "30d"];

    public TimeSpan Length => To - From;

    /// <summary>Unknown ranges fall back to 24 hours. Hourly and daily windows end at the end of the current hour.</summary>
    public static MonitoringWindow For(string? range, DateTimeOffset now)
    {
        now = now.ToUniversalTime();
        var hourEnd = new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, TimeSpan.Zero).AddHours(1);
        switch (range?.Trim().ToLowerInvariant())
        {
            case "1h":
                var fiveEnd = new DateTimeOffset(now.Ticks - now.Ticks % TimeSpan.FromMinutes(5).Ticks, TimeSpan.Zero).AddMinutes(5);
                return new("1h", fiveEnd.AddHours(-1), fiveEnd, "5m");
            case "7d":
                return new("7d", hourEnd.AddDays(-7), hourEnd, "1h");
            case "30d":
                var dayEnd = new DateTimeOffset(now.Year, now.Month, now.Day, 0, 0, 0, TimeSpan.Zero).AddDays(1);
                return new("30d", dayEnd.AddDays(-30), dayEnd, "1d");
            default:
                return new("24h", hourEnd.AddHours(-24), hourEnd, "1h");
        }
    }

    /// <summary>The Postgres interval of one point.</summary>
    internal string StepInterval => Step switch { "5m" => "5 minutes", "1d" => "1 day", _ => "1 hour" };
}

public sealed record MonitoringTiles(
    long Runs, long Finished, long Review, long Failed, int? AvgMs, int? P95Ms, int? SlowestMs, decimal Credits, long Events);

/// <summary>One point over time. P95Ms: the slowest 5% of the runs that ended in this point.</summary>
public sealed record MonitoringPoint(
    DateTimeOffset At, long Runs, long Finished, long Review, long Failed, int? AvgMs, decimal Credits, long Events,
    int? P95Ms = null);

public sealed record MonitoringAgent(
    string Agent, string? Kind, long Runs, long Finished, long Review, long Failed, int? AvgMs, int? P95Ms, int? SlowestMs,
    decimal Credits, string? Version = null);

/// <summary>Runs of one agent per point, in the order of <see cref="MonitoringSnapshot.Series"/>.</summary>
public sealed record MonitoringAgentSeries(string Agent, IReadOnlyList<long> Runs);

/// <summary>One step of an agent's runs: how often it ran and its average time.</summary>
public sealed record MonitoringStep(string Name, long Runs, int? AvgMs);

public sealed record MonitoringCause(string Cause, long Runs);

public sealed record MonitoringSystem(
    string System, long Calls, long Failed, int? AvgMs, int? P95Ms, DateTimeOffset? LastFailedAt,
    IReadOnlyList<string>? Agents = null);

public sealed record MonitoringSignInPoint(DateTimeOffset At, long Succeeded, long Failed);

public sealed record MonitoringCategory(string Category, long Events);

public sealed record MonitoringSnapshot(
    string Range, DateTimeOffset From, DateTimeOffset To, string Step, string Environment, string? Agent,
    MonitoringTiles Tiles, MonitoringTiles Previous, IReadOnlyList<MonitoringPoint> Series, IReadOnlyList<MonitoringAgent> Agents,
    IReadOnlyList<MonitoringCause> FailureCauses, IReadOnlyList<AuditEventRow> LatestFailures,
    IReadOnlyList<MonitoringSystem> Systems, IReadOnlyList<MonitoringSignInPoint> SignIns,
    IReadOnlyList<MonitoringCategory> Categories, int? OpenAlerts = null,
    IReadOnlyList<MonitoringAgentSeries>? AgentSeries = null, string? StepsAgent = null,
    IReadOnlyList<MonitoringStep>? Steps = null, long Running = 0);

/// <summary>
/// Dashboard › Monitoring for one customer, read-only from its log database. Run counts, time and credits come from
/// <c>audit.totals</c> (hourly, kept by the log shipper), except the last hour, which reads the runs themselves in
/// 5-minute points. Per-agent speed (slowest 5%), failure causes, connected systems and sign-ins read the rows of the
/// window, which is at most 30 days of one environment.
/// </summary>
public static class MonitoringReader
{
    public const int LatestFailureCount = 10;
    public const int CauseCount = 8;
    public const int AgentSeriesCount = 6;
    public const int StepCount = 12;

    public static async Task<MonitoringSnapshot> ReadAsync(
        AuditLogSource source, string environment, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        agent = string.IsNullOrWhiteSpace(agent) ? null : agent.Trim();
        await using var conn = await AuditLogReader.OpenAsync(source, ct);
        var raw = w.Step == "5m";

        var series = raw ? await RawSeriesAsync(conn, environment, w, agent, ct) : await TotalsSeriesAsync(conn, environment, w, agent, ct);
        var previousWindow = w with { From = w.From - w.Length, To = w.From };
        var previous = raw
            ? Sum(await RawSeriesAsync(conn, environment, previousWindow, agent, ct), null, null)
            : await TotalsSumAsync(conn, environment, previousWindow, agent, ct);
        var agents = await AgentsAsync(conn, environment, w, agent, ct);
        var tiles = Sum(series, Max(agents.Select(a => a.SlowestMs)), await P95Async(conn, environment, w, agent, ct));
        series = await WithP95Async(conn, environment, w, agent, series, ct);
        var agentSeries = await AgentSeriesAsync(conn, environment, w, agent, series, agents, ct);
        // "Where the time goes": the chosen agent, or the busiest one.
        var stepsAgent = agent ?? agents.FirstOrDefault()?.Agent;
        var steps = stepsAgent is null ? [] : await StepsAsync(conn, environment, w, stepsAgent, ct);

        return new MonitoringSnapshot(
            w.Range, w.From, w.To, w.Step, environment, agent, tiles, previous, series, agents,
            await CausesAsync(conn, environment, w, agent, ct),
            await LatestFailuresAsync(conn, environment, w, agent, ct),
            await SystemsAsync(conn, environment, w, ct),
            await SignInsAsync(conn, environment, w, ct),
            await CategoriesAsync(conn, environment, w, ct),
            // Null while scripts/2026-12-15_audit_log_alerts.sql has not run on this log database.
            await AlertStore.CountOpenAsync(conn, environment, ct),
            agentSeries, stepsAgent, steps,
            await RunningAsync(conn, environment, agent, ct));
    }

    /// <summary>Runs in progress now: started in the last day and not finished yet (older ones are treated as stuck).</summary>
    private static async Task<long> RunningAsync(NpgsqlConnection conn, string env, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT count(*) FROM audit.agent_runs
            WHERE environment = @env AND outcome = 'running' AND finished_at IS NULL AND {NotTest}
                  AND started_at >= now() - interval '1 day' {(agent is null ? "" : "AND agent = @agent")}
            """, conn);
        cmd.CommandTimeout = 60;
        cmd.Parameters.AddWithValue("env", env);
        if (agent is not null)
            cmd.Parameters.AddWithValue("agent", agent);
        return Convert.ToInt64(await cmd.ExecuteScalarAsync(ct));
    }

    /// <summary>Adds the slowest 5% of each point, read from the runs that ended in it.</summary>
    private static async Task<List<MonitoringPoint>> WithP95Async(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, List<MonitoringPoint> series, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT date_bin(@step::interval, coalesce(finished_at, started_at), @from),
                   percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms)
            FROM audit.agent_runs WHERE {RunWindow} AND duration_ms IS NOT NULL {(agent is null ? "" : "AND agent = @agent")}
            GROUP BY 1
            """, conn);
        Window(cmd, env, w, agent);
        var byPoint = new Dictionary<DateTimeOffset, int>();
        await using (var r = await cmd.ExecuteReaderAsync(ct))
            while (await r.ReadAsync(ct))
                byPoint[r.GetFieldValue<DateTimeOffset>(0)] = Convert.ToInt32(r.GetValue(1));
        return series.Select(p => byPoint.TryGetValue(p.At, out var ms) ? p with { P95Ms = ms } : p).ToList();
    }

    /// <summary>Runs per point of the busiest agents (one line each on "Runs by agent").</summary>
    private static async Task<List<MonitoringAgentSeries>> AgentSeriesAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, List<MonitoringPoint> series,
        List<MonitoringAgent> agents, CancellationToken ct)
    {
        var names = agents.Take(AgentSeriesCount).Select(a => a.Agent).ToList();
        if (names.Count == 0)
            return [];
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT agent, date_bin(@step::interval, coalesce(finished_at, started_at), @from), count(*)
            FROM audit.agent_runs WHERE {RunWindow} AND agent = ANY(@agents)
            GROUP BY 1, 2
            """, conn);
        Window(cmd, env, w, null);
        cmd.Parameters.AddWithValue("agents", names.ToArray());
        var index = series.Select((p, i) => (p.At, i)).ToDictionary(x => x.At, x => x.i);
        var runs = names.ToDictionary(n => n, _ => new long[series.Count]);
        await using (var r = await cmd.ExecuteReaderAsync(ct))
            while (await r.ReadAsync(ct))
                if (runs.TryGetValue(r.GetString(0), out var line) && index.TryGetValue(r.GetFieldValue<DateTimeOffset>(1), out var i))
                    line[i] = r.GetInt64(2);
        return names.Select(n => new MonitoringAgentSeries(n, runs[n])).ToList();
    }

    /// <summary>Average time of each step of one agent's runs, in the order the steps run.</summary>
    private static async Task<List<MonitoringStep>> StepsAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT name, count(*), avg(duration_ms)::int
            FROM audit.agent_run_steps
            WHERE environment = @env AND agent = @agent AND started_at >= @from AND started_at < @to
            GROUP BY name ORDER BY min(seq), name LIMIT {StepCount}
            """, conn);
        Window(cmd, env, w, agent);
        var list = new List<MonitoringStep>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringStep(r.GetString(0), r.GetInt64(1), AuditLogReader.Int(r, 2)));
        return list;
    }

    // ---------------------------------------------------------------- runs over time

    /// <summary>Hourly totals, one point per step (gaps filled with zero). Days are summed from the hours.</summary>
    private static async Task<List<MonitoringPoint>> TotalsSeriesAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            WITH t AS (
                SELECT date_bin(@step::interval, bucket, @from) AS at, sum(agent_runs) AS runs, sum(finished) AS finished,
                       sum(sent_for_review) AS review, sum(failed) AS failed, sum(total_ms) AS ms, sum(credits) AS credits,
                       sum(events) AS events
                FROM audit.totals
                WHERE environment = @env AND grain = 'hour' AND bucket >= @from AND bucket < @to {(agent is null ? "" : "AND agent = @agent")}
                GROUP BY 1)
            SELECT s.at, coalesce(t.runs, 0), coalesce(t.finished, 0), coalesce(t.review, 0), coalesce(t.failed, 0),
                   coalesce(t.ms, 0), coalesce(t.credits, 0), coalesce(t.events, 0)
            FROM generate_series(@from, @to - @step::interval, @step::interval) AS s(at)
            LEFT JOIN t ON t.at = s.at
            ORDER BY s.at
            """, conn);
        Window(cmd, env, w, agent);
        return await ReadSeriesAsync(cmd, ct);
    }

    /// <summary>The last hour: runs that finished in each 5 minutes, and events, read from the rows.</summary>
    private static async Task<List<MonitoringPoint>> RawSeriesAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        var agentFilter = agent is null ? "" : "AND agent = @agent";
        await using var cmd = new NpgsqlCommand(
            $"""
            WITH r AS (
                -- Test runs count only for credits (they are charged); runs, results and time are real work.
                SELECT date_bin(@step::interval, coalesce(finished_at, started_at), @from) AS at,
                       count(*) FILTER (WHERE {NotTest}) AS runs,
                       count(*) FILTER (WHERE outcome = 'finished' AND {NotTest}) AS finished,
                       count(*) FILTER (WHERE outcome = 'review' AND {NotTest}) AS review,
                       count(*) FILTER (WHERE outcome = 'failed' AND {NotTest}) AS failed,
                       coalesce(sum(duration_ms) FILTER (WHERE {NotTest}), 0) AS ms, coalesce(sum(credits), 0) AS credits
                FROM audit.agent_runs
                WHERE environment = @env AND outcome IN ('finished', 'review', 'failed')
                  AND started_at >= @from - interval '1 day' AND coalesce(finished_at, started_at) >= @from
                  AND coalesce(finished_at, started_at) < @to {agentFilter}
                GROUP BY 1),
            e AS (
                SELECT date_bin(@step::interval, created_at, @from) AS at, count(*) AS events
                FROM audit.events
                WHERE environment = @env AND created_at >= @from AND created_at < @to {agentFilter}
                GROUP BY 1)
            SELECT s.at, coalesce(r.runs, 0), coalesce(r.finished, 0), coalesce(r.review, 0), coalesce(r.failed, 0),
                   coalesce(r.ms, 0), coalesce(r.credits, 0), coalesce(e.events, 0)
            FROM generate_series(@from, @to - @step::interval, @step::interval) AS s(at)
            LEFT JOIN r ON r.at = s.at
            LEFT JOIN e ON e.at = s.at
            ORDER BY s.at
            """, conn);
        Window(cmd, env, w, agent);
        return await ReadSeriesAsync(cmd, ct);
    }

    private static async Task<List<MonitoringPoint>> ReadSeriesAsync(NpgsqlCommand cmd, CancellationToken ct)
    {
        var list = new List<MonitoringPoint>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var runs = Convert.ToInt64(r.GetValue(1));
            var ms = Convert.ToInt64(r.GetValue(5));
            list.Add(new MonitoringPoint(r.GetFieldValue<DateTimeOffset>(0), runs, Convert.ToInt64(r.GetValue(2)),
                Convert.ToInt64(r.GetValue(3)), Convert.ToInt64(r.GetValue(4)), runs > 0 ? (int)(ms / runs) : null,
                Convert.ToDecimal(r.GetValue(6)), Convert.ToInt64(r.GetValue(7))));
        }
        return list;
    }

    private static async Task<MonitoringTiles> TotalsSumAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT coalesce(sum(agent_runs), 0), coalesce(sum(finished), 0), coalesce(sum(sent_for_review), 0),
                   coalesce(sum(failed), 0), coalesce(sum(total_ms), 0), max(slowest_ms), coalesce(sum(credits), 0),
                   coalesce(sum(events), 0)
            FROM audit.totals
            WHERE environment = @env AND grain = 'hour' AND bucket >= @from AND bucket < @to {(agent is null ? "" : "AND agent = @agent")}
            """, conn);
        Window(cmd, env, w, agent);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        await r.ReadAsync(ct);
        var runs = Convert.ToInt64(r.GetValue(0));
        var ms = Convert.ToInt64(r.GetValue(4));
        return new MonitoringTiles(runs, Convert.ToInt64(r.GetValue(1)), Convert.ToInt64(r.GetValue(2)), Convert.ToInt64(r.GetValue(3)),
            runs > 0 ? (int)(ms / runs) : null, null, r.IsDBNull(5) ? null : r.GetInt32(5), Convert.ToDecimal(r.GetValue(6)),
            Convert.ToInt64(r.GetValue(7)));
    }

    internal static MonitoringTiles Sum(IReadOnlyList<MonitoringPoint> series, int? slowestMs, int? p95Ms)
    {
        long runs = 0, finished = 0, review = 0, failed = 0, events = 0, ms = 0;
        decimal credits = 0;
        foreach (var p in series)
        {
            runs += p.Runs;
            finished += p.Finished;
            review += p.Review;
            failed += p.Failed;
            events += p.Events;
            credits += p.Credits;
            ms += (long)(p.AvgMs ?? 0) * p.Runs;
        }
        return new MonitoringTiles(runs, finished, review, failed, runs > 0 ? (int)(ms / runs) : null, p95Ms, slowestMs, credits, events);
    }

    private static int? Max(IEnumerable<int?> values) => values.Where(v => v.HasValue).DefaultIfEmpty(null).Max();

    // ---------------------------------------------------------------- agents and speed

    /// <summary>
    /// Real work only: test runs (Agent Builder test sets and Try it) are not tickets, so they are left out of runs, speed,
    /// failures and alerts. Older test runs are known by their correlation id (eval-… / try-…); newer ones say trigger_type 'test'.
    /// </summary>
    internal const string NotTest =
        "coalesce(trigger_type, '') <> 'test' AND coalesce(context ->> 'correlation_id', '') !~ '^(eval|try)-'";

    internal const string RunWindow =
        "environment = @env AND outcome IN ('finished', 'review', 'failed') AND started_at >= @from - interval '1 day' " +
        "AND coalesce(finished_at, started_at) >= @from AND coalesce(finished_at, started_at) < @to AND " + NotTest;

    private static async Task<int?> P95Async(NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms)
            FROM audit.agent_runs WHERE {RunWindow} AND duration_ms IS NOT NULL {(agent is null ? "" : "AND agent = @agent")}
            """, conn);
        Window(cmd, env, w, agent);
        var v = await cmd.ExecuteScalarAsync(ct);
        return v is null or DBNull ? null : Convert.ToInt32(v);
    }

    private static async Task<List<MonitoringAgent>> AgentsAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT agent, max(agent_kind), count(*),
                   count(*) FILTER (WHERE outcome = 'finished'), count(*) FILTER (WHERE outcome = 'review'),
                   count(*) FILTER (WHERE outcome = 'failed'), avg(duration_ms)::int,
                   percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms), max(duration_ms), coalesce(sum(credits), 0),
                   max(agent_version)
            FROM audit.agent_runs WHERE {RunWindow} {(agent is null ? "" : "AND agent = @agent")}
            GROUP BY agent ORDER BY count(*) DESC, agent LIMIT 100
            """, conn);
        Window(cmd, env, w, agent);
        var list = new List<MonitoringAgent>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringAgent(r.GetString(0), AuditLogReader.Str(r, 1), r.GetInt64(2), r.GetInt64(3), r.GetInt64(4),
                r.GetInt64(5), AuditLogReader.Int(r, 6), AuditLogReader.Int(r, 7), AuditLogReader.Int(r, 8), r.GetDecimal(9),
                AuditLogReader.Str(r, 10)));
        return list;
    }

    // ---------------------------------------------------------------- failures

    private static async Task<List<MonitoringCause>> CausesAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT coalesce(nullif(error_code, ''), nullif(left(outcome_reason, 160), ''), 'Unknown') AS cause, count(*)
            FROM audit.agent_runs WHERE {RunWindow} AND outcome = 'failed' {(agent is null ? "" : "AND agent = @agent")}
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT {CauseCount}
            """, conn);
        Window(cmd, env, w, agent);
        var list = new List<MonitoringCause>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringCause(r.GetString(0), r.GetInt64(1)));
        return list;
    }

    /// <summary>The newest failed agent runs as their Audit &amp; Logs entries, so the page opens the same popup.</summary>
    private static async Task<List<AuditEventRow>> LatestFailuresAsync(
        NpgsqlConnection conn, string env, MonitoringWindow w, string? agent, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT {AuditLogReader.EventColumns} FROM audit.events
            WHERE environment = @env AND created_at >= @from AND created_at < @to AND actor_type = 'agent' AND result = 'failed'
                  AND coalesce(correlation_id, '') !~ '^(eval|try)-'
                  AND NOT (jsonb_typeof(context) = 'object' AND context ->> 'test' IS NOT NULL)
                  {(agent is null ? "" : "AND agent = @agent")}
            ORDER BY created_at DESC, id DESC LIMIT {LatestFailureCount}
            """, conn);
        Window(cmd, env, w, agent);
        var list = new List<AuditEventRow>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(AuditLogReader.ReadEvent(r));
        return list;
    }

    // ---------------------------------------------------------------- connected systems, sign-ins, categories

    /// <summary>Calls to connected systems (Integrations events), by system: calls, failures and time.</summary>
    private static async Task<List<MonitoringSystem>> SystemsAsync(NpgsqlConnection conn, string env, MonitoringWindow w, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT coalesce(nullif(target_name, ''), nullif(target_type, ''), 'Other') AS system, count(*),
                   count(*) FILTER (WHERE result IN ('failed', 'denied')), avg(duration_ms)::int,
                   percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms),
                   max(created_at) FILTER (WHERE result IN ('failed', 'denied')),
                   array_remove(array_agg(DISTINCT agent), NULL)
            FROM audit.events
            WHERE environment = @env AND created_at >= @from AND created_at < @to AND category = 'connector'
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 50
            """, conn);
        Window(cmd, env, w, null);
        var list = new List<MonitoringSystem>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringSystem(r.GetString(0), r.GetInt64(1), r.GetInt64(2), AuditLogReader.Int(r, 3),
                AuditLogReader.Int(r, 4), r.IsDBNull(5) ? null : r.GetFieldValue<DateTimeOffset>(5),
                r.IsDBNull(6) ? [] : r.GetFieldValue<string[]>(6)));
        return list;
    }

    private static async Task<List<MonitoringSignInPoint>> SignInsAsync(NpgsqlConnection conn, string env, MonitoringWindow w, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            WITH e AS (
                SELECT date_bin(@step::interval, created_at, @from) AS at,
                       count(*) FILTER (WHERE result = 'success') AS ok,
                       count(*) FILTER (WHERE result IN ('failed', 'denied')) AS failed
                FROM audit.events
                WHERE environment = @env AND created_at >= @from AND created_at < @to AND category = 'sign_in'
                GROUP BY 1)
            SELECT s.at, coalesce(e.ok, 0), coalesce(e.failed, 0)
            FROM generate_series(@from, @to - @step::interval, @step::interval) AS s(at)
            LEFT JOIN e ON e.at = s.at
            ORDER BY s.at
            """, conn);
        Window(cmd, env, w, null);
        var list = new List<MonitoringSignInPoint>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringSignInPoint(r.GetFieldValue<DateTimeOffset>(0), r.GetInt64(1), r.GetInt64(2)));
        return list;
    }

    private static async Task<List<MonitoringCategory>> CategoriesAsync(NpgsqlConnection conn, string env, MonitoringWindow w, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT category, count(*) FROM audit.events
            WHERE environment = @env AND created_at >= @from AND created_at < @to
            GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20
            """, conn);
        Window(cmd, env, w, null);
        var list = new List<MonitoringCategory>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new MonitoringCategory(r.GetString(0), r.GetInt64(1)));
        return list;
    }

    private static void Window(NpgsqlCommand cmd, string env, MonitoringWindow w, string? agent)
    {
        cmd.CommandTimeout = 60;
        cmd.Parameters.AddWithValue("env", env);
        cmd.Parameters.AddWithValue("from", w.From.ToUniversalTime());
        cmd.Parameters.AddWithValue("to", w.To.ToUniversalTime());
        cmd.Parameters.AddWithValue("step", w.StepInterval);
        if (agent is not null)
            cmd.Parameters.AddWithValue("agent", agent);
    }
}
