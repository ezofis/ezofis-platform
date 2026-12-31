using System.Globalization;
using System.Text.Json.Nodes;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Catalog;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>A tenant whose outbox is copied to its log database.</summary>
/// <param name="Environment">The catalog value: live | sandbox.</param>
/// <param name="LogConnectionString">From the catalog: host, port and database, without login.</param>
public sealed record LogShipTarget(Guid TenantId, string Environment, string TenantConnectionString, string LogConnectionString)
{
    /// <summary>The log DB value: app | sandbox.</summary>
    public string LogEnvironment =>
        string.Equals(Environment, "sandbox", StringComparison.OrdinalIgnoreCase) ? "sandbox" : "app";
}

/// <summary>What one round did for a tenant. <see cref="Skipped"/>: incomplete rows, marked done with a LastError.</summary>
public sealed record LogShipResult(int Taken, int Events, int Runs, int RunsFinished, int Steps, int Skipped)
{
    internal IReadOnlyList<long> SkippedSeqs { get; init; } = [];
}

/// <summary>
/// Copies a tenant's <c>activitylog."AuditOutbox"</c> to its log database (<c>audit.events</c>, <c>agent_runs</c>,
/// <c>agent_run_steps</c>, <c>totals</c>):
/// <list type="bullet">
/// <item>rows are taken with <c>FOR UPDATE SKIP LOCKED</c>, so two API instances never copy the same row;</item>
/// <item>the outbox <c>Id</c> and the payload's own time become the log row key, and inserts use
/// <c>ON CONFLICT DO NOTHING</c>, so a retried copy never saves a row twice;</item>
/// <item>totals count only rows that were new (<c>RETURNING</c>), so a retry never counts them twice either;</item>
/// <item>the outbox rows are marked shipped only after the log DB has committed.</item>
/// </list>
/// </summary>
public sealed class LogShipper(AuditLogDatabaseOptions options, ILogger logger)
{
    /// <summary>Rows that failed this many times are left alone (their LastError says why).</summary>
    public const int MaxAttempts = 10;

    private sealed record Col(string Name, string Type, int Max = 0);

    private static readonly Col[] EventCols =
    [
        new("id", "uuid"), new("environment", "text"), new("created_at", "timestamptz"), new("tenant_id", "uuid"),
        new("category", "text", 64), new("action", "text", 128), new("title", "text", 512), new("severity", "text", 16),
        new("result", "text", 16), new("actor_type", "text", 16), new("actor_id", "text", 128),
        new("actor_name", "text", 256), new("actor_email", "text", 256), new("target_type", "text", 64),
        new("target_id", "text", 128), new("target_name", "text", 512), new("agent", "text", 128),
        new("agent_kind", "text", 16), new("run_id", "uuid"), new("correlation_id", "text", 64), new("source", "text", 16),
        new("ip_address", "text", 64), new("http_method", "text", 10), new("path", "text", 512),
        new("status_code", "integer"), new("duration_ms", "integer"), new("changes", "jsonb"), new("context", "jsonb")
    ];

    private static readonly Col[] RunCols =
    [
        new("run_id", "uuid"), new("environment", "text"), new("started_at", "timestamptz"), new("tenant_id", "uuid"),
        new("agent", "text", 128), new("agent_kind", "text", 16), new("agent_version", "text", 64),
        new("trigger_type", "text", 32), new("started_by", "text", 256), new("subject_type", "text", 64),
        new("subject_id", "text", 128), new("subject_name", "text", 512), new("outcome", "text", 16),
        new("outcome_reason", "text"), new("finished_at", "timestamptz"), new("duration_ms", "integer"),
        new("steps", "integer"), new("model", "text", 128), new("input_tokens", "integer"),
        new("output_tokens", "integer"), new("credits", "numeric"), new("error_code", "text", 64), new("context", "jsonb")
    ];

    /// <summary>The columns a finished run may change (the writer role can update only these).</summary>
    private static readonly string[] RunFinishCols =
    [
        "outcome", "outcome_reason", "finished_at", "duration_ms", "steps", "model",
        "input_tokens", "output_tokens", "credits", "error_code"
    ];

    private static readonly Col[] StepCols =
    [
        new("step_id", "uuid"), new("environment", "text"), new("started_at", "timestamptz"), new("run_id", "uuid"),
        new("tenant_id", "uuid"), new("agent", "text", 128), new("seq", "integer"), new("name", "text", 256),
        new("status", "text", 16), new("summary", "text"), new("evidence", "jsonb"), new("duration_ms", "integer"),
        new("model", "text", 128), new("input_tokens", "integer"), new("output_tokens", "integer"),
        new("error_message", "text")
    ];

    private sealed record OutboxRow(long Seq, Guid Id, string Kind, DateTime CreatedAtUtc, JsonObject Payload);

    /// <summary>One round for one tenant: up to <see cref="AuditLogDatabaseOptions.ShipBatchSize"/> rows.</summary>
    public async Task<LogShipResult> ShipAsync(LogShipTarget target, CancellationToken cancellationToken)
    {
        await using var tenant = new NpgsqlConnection(TenantConnection(target));
        await tenant.OpenAsync(cancellationToken);
        await using var tx = await tenant.BeginTransactionAsync(cancellationToken);

        List<OutboxRow> rows;
        try
        {
            rows = await TakeAsync(tenant, tx, cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return new LogShipResult(0, 0, 0, 0, 0, 0); // no outbox in this tenant DB yet
        }

        if (rows.Count == 0)
        {
            await tx.CommitAsync(cancellationToken);
            return new LogShipResult(0, 0, 0, 0, 0, 0);
        }

        var seqs = rows.Select(r => r.Seq).ToArray();
        LogShipResult result;
        try
        {
            result = await WriteWithPartitionRetryAsync(target, rows, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await using (var fail = new NpgsqlCommand(
                """
                UPDATE activitylog."AuditOutbox"
                SET "Attempts" = "Attempts" + 1, "LastError" = left(@err, 2000)
                WHERE "Seq" = ANY(@seqs)
                """, tenant, tx))
            {
                fail.Parameters.AddWithValue("err", ex.Message);
                fail.Parameters.AddWithValue("seqs", seqs);
                await fail.ExecuteNonQueryAsync(CancellationToken.None);
            }
            await tx.CommitAsync(CancellationToken.None);
            throw;
        }

        await using (var done = new NpgsqlCommand(
            """
            UPDATE activitylog."AuditOutbox"
            SET "ShippedAtUtc" = now(),
                "LastError" = CASE WHEN "Seq" = ANY(@skipped) THEN 'Incomplete: not copied' END
            WHERE "Seq" = ANY(@seqs)
            """, tenant, tx))
        {
            done.Parameters.AddWithValue("seqs", seqs);
            done.Parameters.AddWithValue("skipped", result.SkippedSeqs.ToArray());
            await done.ExecuteNonQueryAsync(cancellationToken);
        }
        await tx.CommitAsync(cancellationToken);
        return result;
    }

    /// <summary>Deletes outbox rows shipped more than <see cref="AuditLogDatabaseOptions.KeepShippedDays"/> days ago.</summary>
    public async Task<int> DeleteShippedAsync(LogShipTarget target, CancellationToken cancellationToken)
    {
        await using var tenant = new NpgsqlConnection(TenantConnection(target));
        await tenant.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """
            DELETE FROM activitylog."AuditOutbox"
            WHERE "ShippedAtUtc" IS NOT NULL AND "ShippedAtUtc" < now() - make_interval(days => @days)
            """, tenant);
        cmd.Parameters.AddWithValue("days", Math.Max(1, options.KeepShippedDays));
        try
        {
            return await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return 0;
        }
    }

    /// <summary>Rows waiting and the age of the oldest one, for the health check.</summary>
    public static async Task<(long Waiting, DateTime? OldestUtc)> BacklogAsync(LogShipTarget target, CancellationToken cancellationToken)
    {
        await using var tenant = new NpgsqlConnection(TenantConnection(target));
        await tenant.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT count(*), min("CreatedAtUtc") FROM activitylog."AuditOutbox"
            WHERE "ShippedAtUtc" IS NULL AND "Attempts" < @max
            """, tenant);
        cmd.Parameters.AddWithValue("max", MaxAttempts);
        try
        {
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            await reader.ReadAsync(cancellationToken);
            return (reader.GetInt64(0), reader.IsDBNull(1) ? null : reader.GetFieldValue<DateTime>(1));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            return (0, null);
        }
    }

    /// <summary>
    /// Copies this tenant's hourly totals changed since <paramref name="sinceUtc"/> to
    /// <c>catalog."TenantLogHourlyTotals"</c> (whole values, so repeating it is harmless).
    /// </summary>
    public async Task<int> SyncCatalogTotalsAsync(
        LogShipTarget target, string catalogConnectionString, DateTime sinceUtc, CancellationToken cancellationToken)
    {
        var rows = new JsonArray();
        await using (var log = new NpgsqlConnection(WriterConnectionString(target)))
        {
            await log.OpenAsync(cancellationToken);
            await using var read = new NpgsqlCommand(
                """
                SELECT bucket, agent, events, agent_runs, finished, sent_for_review, failed, total_ms, slowest_ms, credits
                FROM audit.totals
                WHERE grain = 'hour' AND tenant_id = @t AND environment = @env AND updated_at >= @since
                """, log);
            read.Parameters.AddWithValue("t", target.TenantId);
            read.Parameters.AddWithValue("env", target.LogEnvironment);
            read.Parameters.AddWithValue("since", DateTime.SpecifyKind(sinceUtc, DateTimeKind.Utc));
            await using var reader = await read.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var runs = reader.GetInt32(3);
                rows.Add(new JsonObject
                {
                    ["hour"] = reader.GetFieldValue<DateTime>(0).ToString("o", CultureInfo.InvariantCulture),
                    ["agent"] = reader.GetString(1),
                    ["events"] = reader.GetInt32(2),
                    ["runs"] = runs,
                    ["finished"] = reader.GetInt32(4),
                    ["review"] = reader.GetInt32(5),
                    ["failed"] = reader.GetInt32(6),
                    ["avg_ms"] = runs > 0 ? (int)Math.Min(int.MaxValue, reader.GetInt64(7) / runs) : null,
                    ["slowest_ms"] = reader.IsDBNull(8) ? null : reader.GetInt32(8),
                    ["credits"] = reader.GetDecimal(9)
                });
            }
        }

        if (rows.Count == 0)
            return 0;

        await using var catalog = new NpgsqlConnection(catalogConnectionString);
        await catalog.OpenAsync(cancellationToken);
        await using var upsert = new NpgsqlCommand(
            """
            INSERT INTO catalog."TenantLogHourlyTotals"
                ("TenantId", "Environment", "HourUtc", "Agent", "Events", "AgentRuns", "Finished", "SentForReview",
                 "Failed", "SlowestMs", "AvgMs", "Credits", "UpdatedAtUtc")
            SELECT @t, @env, r.hour, r.agent, r.events, r.runs, r.finished, r.review, r.failed, r.slowest_ms, r.avg_ms,
                   r.credits, now()
            FROM jsonb_to_recordset(@rows) AS r(hour timestamptz, agent text, events int, runs int, finished int,
                                                review int, failed int, avg_ms int, slowest_ms int, credits numeric)
            ON CONFLICT ("TenantId", "Environment", "HourUtc", "Agent") DO UPDATE SET
                "Events" = EXCLUDED."Events", "AgentRuns" = EXCLUDED."AgentRuns", "Finished" = EXCLUDED."Finished",
                "SentForReview" = EXCLUDED."SentForReview", "Failed" = EXCLUDED."Failed",
                "SlowestMs" = EXCLUDED."SlowestMs", "AvgMs" = EXCLUDED."AvgMs", "Credits" = EXCLUDED."Credits",
                "UpdatedAtUtc" = now()
            """, catalog);
        upsert.Parameters.AddWithValue("t", target.TenantId);
        upsert.Parameters.AddWithValue("env", target.LogEnvironment == "app" ? "live" : "sandbox");
        upsert.Parameters.Add(new NpgsqlParameter("rows", NpgsqlDbType.Jsonb) { Value = rows.ToJsonString() });
        return await upsert.ExecuteNonQueryAsync(cancellationToken);
    }

    private async Task<List<OutboxRow>> TakeAsync(NpgsqlConnection tenant, NpgsqlTransaction tx, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Seq", "Id", "Kind", "CreatedAtUtc", "Payload"::text
            FROM activitylog."AuditOutbox"
            WHERE "ShippedAtUtc" IS NULL AND "Attempts" < @max
            ORDER BY "Seq"
            LIMIT @n
            FOR UPDATE SKIP LOCKED
            """, tenant, tx);
        cmd.Parameters.AddWithValue("max", MaxAttempts);
        cmd.Parameters.AddWithValue("n", Math.Clamp(options.ShipBatchSize, 1, 5000));

        var rows = new List<OutboxRow>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            JsonObject payload;
            try
            {
                payload = JsonNode.Parse(reader.GetString(4)) as JsonObject ?? new JsonObject();
            }
            catch
            {
                payload = new JsonObject();
            }

            rows.Add(new OutboxRow(
                reader.GetInt64(0), reader.GetGuid(1), reader.GetString(2),
                DateTime.SpecifyKind(reader.GetFieldValue<DateTime>(3), DateTimeKind.Utc), payload));
        }

        return rows;
    }

    private async Task<LogShipResult> WriteWithPartitionRetryAsync(
        LogShipTarget target, List<OutboxRow> rows, CancellationToken ct)
    {
        try
        {
            return await WriteAsync(target, rows, ct);
        }
        catch (PostgresException ex) when (IsNoPartition(ex))
        {
            logger.LogInformation("Log DB {Database}: adding missing partitions", new NpgsqlConnectionStringBuilder(target.LogConnectionString).Database);
            await EnsurePartitionsAsync(target, ct);
            return await WriteAsync(target, rows, ct);
        }
    }

    internal static bool IsNoPartition(PostgresException ex) =>
        ex.SqlState == PostgresErrorCodes.CheckViolation
        && ex.MessageText.Contains("no partition", StringComparison.OrdinalIgnoreCase);

    /// <summary><c>audit.ensure_partitions(3)</c> as the owner role (the admin login of the tenant connection).</summary>
    private static async Task EnsurePartitionsAsync(LogShipTarget target, CancellationToken ct)
    {
        await using var owner = new NpgsqlConnection(OwnerConnectionString(target));
        await owner.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            $"SET ROLE {LogDatabaseCreator.OwnerRole}; SELECT audit.ensure_partitions(3);", owner);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private async Task<LogShipResult> WriteAsync(LogShipTarget target, List<OutboxRow> rows, CancellationToken ct)
    {
        var env = target.LogEnvironment;
        var events = new List<JsonObject>();
        var starts = new List<JsonObject>();
        var ends = new List<JsonObject>();
        var steps = new List<JsonObject>();
        var skipped = new List<long>();

        foreach (var row in rows)
        {
            var mapped = row.Kind switch
            {
                Kinds.Event => MapEvent(row, target.TenantId, env),
                Kinds.RunStart or Kinds.RunEnd => MapRun(row, target.TenantId, env),
                Kinds.Step => MapStep(row, target.TenantId, env),
                _ => null
            };

            if (mapped is null)
            {
                skipped.Add(row.Seq);
                logger.LogWarning("Outbox row {Id} ({Kind}) is incomplete and was not copied", row.Id, row.Kind);
                continue;
            }

            (row.Kind switch
            {
                Kinds.Event => events,
                Kinds.RunStart => starts,
                Kinds.RunEnd => ends,
                _ => steps
            }).Add(mapped);
        }

        await using var log = new NpgsqlConnection(WriterConnectionString(target));
        await log.OpenAsync(ct);
        await using var tx = await log.BeginTransactionAsync(ct);

        var newEvents = await InsertReturningAsync(log, tx, "audit.events", EventCols, events, "id", ct);
        await InsertReturningAsync(log, tx, "audit.agent_runs", RunCols, starts, "run_id", ct);
        // A run_end whose start never arrived becomes a complete run row; one with a start closes it below.
        var endInserted = await InsertReturningAsync(log, tx, "audit.agent_runs", RunCols, ends, "run_id", ct);
        var endUpdated = await FinishRunsAsync(log, tx, ends, ct);
        await InsertReturningAsync(log, tx, "audit.agent_run_steps", StepCols, steps, "step_id", ct);

        var finished = ends
            .Where(e => endInserted.Contains(e["run_id"]!.GetValue<string>()) || endUpdated.Contains(e["run_id"]!.GetValue<string>()))
            .GroupBy(e => e["run_id"]!.GetValue<string>())
            .Select(g => g.First())
            .ToList();
        var newEventRows = events.Where(e => newEvents.Contains(e["id"]!.GetValue<string>())).ToList();
        await AddTotalsAsync(log, tx, target, newEventRows, finished, ct);

        await tx.CommitAsync(ct);
        return new LogShipResult(rows.Count, newEventRows.Count, starts.Count, finished.Count, steps.Count, skipped.Count)
        {
            SkippedSeqs = skipped
        };
    }

    private static async Task<HashSet<string>> InsertReturningAsync(
        NpgsqlConnection log, NpgsqlTransaction tx, string table, Col[] cols, List<JsonObject> rows, string key, CancellationToken ct)
    {
        var inserted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (rows.Count == 0)
            return inserted;

        var names = string.Join(", ", cols.Select(c => c.Name));
        var types = string.Join(", ", cols.Select(c => $"{c.Name} {c.Type}"));
        await using var cmd = new NpgsqlCommand(
            $"""
            INSERT INTO {table} ({names})
            SELECT {names} FROM jsonb_to_recordset(@rows) AS r({types})
            ON CONFLICT DO NOTHING
            RETURNING {key}::text
            """, log, tx);
        cmd.Parameters.Add(new NpgsqlParameter("rows", NpgsqlDbType.Jsonb) { Value = new JsonArray([.. rows.Select(r => (JsonNode)r.DeepClone())]).ToJsonString() });
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            inserted.Add(reader.GetString(0));
        return inserted;
    }

    /// <summary>Closes the runs that are still open. Returns the run ids it closed.</summary>
    private static async Task<HashSet<string>> FinishRunsAsync(
        NpgsqlConnection log, NpgsqlTransaction tx, List<JsonObject> ends, CancellationToken ct)
    {
        var closed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (ends.Count == 0)
            return closed;

        var types = string.Join(", ", RunCols.Select(c => $"{c.Name} {c.Type}"));
        var sets = string.Join(", ", RunFinishCols.Select(c => $"{c} = e.{c}"));
        await using var cmd = new NpgsqlCommand(
            $"""
            UPDATE audit.agent_runs AS a SET {sets}
            FROM jsonb_to_recordset(@rows) AS e({types})
            WHERE a.run_id = e.run_id AND a.environment = e.environment AND a.started_at = e.started_at
              AND a.finished_at IS NULL
            RETURNING a.run_id::text
            """, log, tx);
        cmd.Parameters.Add(new NpgsqlParameter("rows", NpgsqlDbType.Jsonb) { Value = new JsonArray([.. ends.Select(r => (JsonNode)r.DeepClone())]).ToJsonString() });
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            closed.Add(reader.GetString(0));
        return closed;
    }

    private static async Task AddTotalsAsync(
        NpgsqlConnection log, NpgsqlTransaction tx, LogShipTarget target,
        List<JsonObject> events, List<JsonObject> finishedRuns, CancellationToken ct)
    {
        var buckets = new Dictionary<(DateTime Hour, string Agent), TotalsRow>();
        TotalsRow Get(DateTime at, string? agent)
        {
            var hour = new DateTime(at.Year, at.Month, at.Day, at.Hour, 0, 0, DateTimeKind.Utc);
            var key = (hour, agent ?? string.Empty);
            if (!buckets.TryGetValue(key, out var row))
                buckets[key] = row = new TotalsRow();
            return row;
        }

        foreach (var e in events)
            Get(Time(e["created_at"]), Str(e["agent"])).Events++;

        foreach (var r in finishedRuns)
        {
            var t = Get(Time(r["started_at"]), Str(r["agent"]));
            if (IsTestRun(r))
            {
                // A test-set or Try it run is not real work: only its credits count (they are charged).
                t.Credits += Dec(r["credits"]) ?? 0;
                continue;
            }
            t.Runs++;
            switch (Str(r["outcome"]))
            {
                case "finished": t.Finished++; break;
                case "review": t.Review++; break;
                case "failed": t.Failed++; break;
            }
            var ms = Int(r["duration_ms"]) ?? 0;
            t.TotalMs += ms;
            t.SlowestMs = Math.Max(t.SlowestMs ?? 0, ms);
            t.Credits += Dec(r["credits"]) ?? 0;
            t.InputTokens += Int(r["input_tokens"]) ?? 0;
            t.OutputTokens += Int(r["output_tokens"]) ?? 0;
        }

        if (buckets.Count == 0)
            return;

        var rows = new JsonArray();
        foreach (var ((hour, agent), t) in buckets)
        {
            rows.Add(new JsonObject
            {
                ["bucket"] = hour.ToString("o", CultureInfo.InvariantCulture),
                ["agent"] = agent,
                ["events"] = t.Events,
                ["agent_runs"] = t.Runs,
                ["finished"] = t.Finished,
                ["sent_for_review"] = t.Review,
                ["failed"] = t.Failed,
                ["total_ms"] = t.TotalMs,
                ["slowest_ms"] = t.SlowestMs,
                ["credits"] = t.Credits,
                ["input_tokens"] = t.InputTokens,
                ["output_tokens"] = t.OutputTokens
            });
        }

        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO audit.totals AS t (grain, bucket, environment, tenant_id, agent, events, agent_runs, finished,
                                           sent_for_review, failed, total_ms, slowest_ms, credits, input_tokens,
                                           output_tokens, updated_at)
            SELECT 'hour', r.bucket, @env, @tenant, r.agent, r.events, r.agent_runs, r.finished, r.sent_for_review,
                   r.failed, r.total_ms, r.slowest_ms, r.credits, r.input_tokens, r.output_tokens, now()
            FROM jsonb_to_recordset(@rows) AS r(bucket timestamptz, agent text, events int, agent_runs int, finished int,
                                                sent_for_review int, failed int, total_ms bigint, slowest_ms int,
                                                credits numeric, input_tokens bigint, output_tokens bigint)
            ON CONFLICT (grain, bucket, environment, tenant_id, agent) DO UPDATE SET
                events          = t.events + EXCLUDED.events,
                agent_runs      = t.agent_runs + EXCLUDED.agent_runs,
                finished        = t.finished + EXCLUDED.finished,
                sent_for_review = t.sent_for_review + EXCLUDED.sent_for_review,
                failed          = t.failed + EXCLUDED.failed,
                total_ms        = t.total_ms + EXCLUDED.total_ms,
                slowest_ms      = CASE WHEN t.slowest_ms IS NULL OR EXCLUDED.slowest_ms > t.slowest_ms
                                       THEN EXCLUDED.slowest_ms ELSE t.slowest_ms END,
                credits         = t.credits + EXCLUDED.credits,
                input_tokens    = t.input_tokens + EXCLUDED.input_tokens,
                output_tokens   = t.output_tokens + EXCLUDED.output_tokens,
                updated_at      = now()
            """, log, tx);
        cmd.Parameters.AddWithValue("env", target.LogEnvironment);
        cmd.Parameters.AddWithValue("tenant", target.TenantId);
        cmd.Parameters.Add(new NpgsqlParameter("rows", NpgsqlDbType.Jsonb) { Value = rows.ToJsonString() });
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private sealed class TotalsRow
    {
        public int Events, Runs, Finished, Review, Failed;
        public long TotalMs, InputTokens, OutputTokens;
        public int? SlowestMs;
        public decimal Credits;
    }

    // ---------------------------------------------------------------- payload → log row

    private static class Kinds
    {
        public const string Event = "event";
        public const string RunStart = "run_start";
        public const string RunEnd = "run_end";
        public const string Step = "step";
    }

    private static JsonObject? MapEvent(OutboxRow row, Guid tenantId, string env)
    {
        var p = row.Payload;
        var action = Str(p["action"]) ?? "event";
        var o = Fill(EventCols, p);
        o["id"] = row.Id.ToString();
        o["environment"] = env;
        o["created_at"] = Iso(TimeOr(p["created_at"], row.CreatedAtUtc));
        o["tenant_id"] = tenantId.ToString();
        o["category"] ??= "system";
        o["action"] = Cut(action, 128);
        o["title"] ??= Cut(action, 512);
        o["severity"] ??= "info";
        o["result"] ??= "success";
        o["actor_type"] ??= "system";
        o["source"] ??= "record";
        return o;
    }

    private static JsonObject? MapRun(OutboxRow row, Guid tenantId, string env)
    {
        var p = row.Payload;
        var o = Fill(RunCols, p);
        if (o["run_id"] is null || o["agent"] is null)
            return null;
        // run_start: started_at defaults to the row time; run_end must say which run (started_at) it closes.
        var started = row.Kind == Kinds.RunStart ? TimeOr(p["started_at"], TimeOr(p["created_at"], row.CreatedAtUtc)) : TimeOrNull(p["started_at"]);
        if (started is null)
            return null;
        o["environment"] = env;
        o["tenant_id"] = tenantId.ToString();
        o["started_at"] = Iso(started.Value);
        o["agent_kind"] ??= "builtin";
        if (row.Kind == Kinds.RunStart)
        {
            o["outcome"] ??= "running";
        }
        else
        {
            o["finished_at"] = Iso(TimeOr(p["finished_at"], TimeOr(p["created_at"], row.CreatedAtUtc)));
            o["outcome"] ??= "finished";
        }
        return o;
    }

    private static JsonObject? MapStep(OutboxRow row, Guid tenantId, string env)
    {
        var p = row.Payload;
        var o = Fill(StepCols, p);
        if (o["run_id"] is null || o["agent"] is null || o["name"] is null)
            return null;
        o["step_id"] ??= row.Id.ToString();
        o["environment"] = env;
        o["tenant_id"] = tenantId.ToString();
        o["started_at"] = Iso(TimeOr(p["started_at"], TimeOr(p["created_at"], row.CreatedAtUtc)));
        o["seq"] ??= 0;
        o["status"] ??= "done";
        return o;
    }

    /// <summary>Copies the known columns from a payload, with the right type; wrong values become null.</summary>
    private static JsonObject Fill(Col[] cols, JsonObject p)
    {
        var o = new JsonObject();
        foreach (var c in cols)
        {
            var v = p[c.Name];
            JsonNode? value = c.Type switch
            {
                "uuid" => Guid.TryParse(Str(v), out var g) ? JsonValue.Create(g.ToString()) : null,
                "timestamptz" => TimeOrNull(v) is { } t ? JsonValue.Create(Iso(t)) : null,
                "integer" => Int(v) is { } i ? JsonValue.Create(i) : null,
                "numeric" => Dec(v) is { } d ? JsonValue.Create(d) : null,
                "jsonb" => v?.DeepClone(),
                _ => Cut(Str(v), c.Max) is { } s ? JsonValue.Create(s) : null
            };
            o[c.Name] = value;
        }
        return o;
    }

    /// <summary>A run on sample data (Agent Builder test set or Try it), as <see cref="MonitoringReader.NotTest"/> reads it.</summary>
    internal static bool IsTestRun(JsonObject run) =>
        Str(run["trigger_type"]) == "test"
        || run["context"] is JsonObject c && Str(c["correlation_id"]) is { } corr
           && (corr.StartsWith("eval-", StringComparison.Ordinal) || corr.StartsWith("try-", StringComparison.Ordinal));

    private static string? Str(JsonNode? v)
    {
        if (v is not JsonValue jv)
            return null;
        var s = jv.TryGetValue<string>(out var str) ? str : jv.ToJsonString().Trim('"');
        return string.IsNullOrWhiteSpace(s) ? null : s;
    }

    private static int? Int(JsonNode? v)
    {
        if (v is not JsonValue jv) return null;
        if (jv.TryGetValue<int>(out var i)) return i;
        if (jv.TryGetValue<long>(out var l)) return (int)Math.Clamp(l, int.MinValue, int.MaxValue);
        if (jv.TryGetValue<double>(out var d) && !double.IsNaN(d)) return (int)Math.Clamp(d, int.MinValue, int.MaxValue);
        return int.TryParse(Str(v), NumberStyles.Integer, CultureInfo.InvariantCulture, out var p) ? p : null;
    }

    private static decimal? Dec(JsonNode? v)
    {
        if (v is not JsonValue jv) return null;
        if (jv.TryGetValue<decimal>(out var m)) return m;
        if (jv.TryGetValue<double>(out var d) && !double.IsNaN(d) && !double.IsInfinity(d)) return (decimal)d;
        return decimal.TryParse(Str(v), NumberStyles.Number, CultureInfo.InvariantCulture, out var p) ? p : null;
    }

    private static DateTime? TimeOrNull(JsonNode? v)
    {
        if (v is JsonValue jv && jv.TryGetValue<DateTime>(out var dt))
            return dt.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(dt, DateTimeKind.Utc) : dt.ToUniversalTime();
        return DateTimeOffset.TryParse(Str(v), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dto)
            ? dto.UtcDateTime
            : null;
    }

    private static DateTime TimeOr(JsonNode? v, DateTime fallback) => TimeOrNull(v) ?? fallback;

    private static DateTime Time(JsonNode? v) => TimeOrNull(v) ?? DateTime.UtcNow;

    private static string Iso(DateTime t) =>
        DateTime.SpecifyKind(t, DateTimeKind.Utc).ToString("yyyy-MM-dd'T'HH:mm:ss.ffffff'Z'", CultureInfo.InvariantCulture);

    private static string? Cut(string? s, int max) => s is null || max <= 0 || s.Length <= max ? s : s[..max];

    // ---------------------------------------------------------------- connections

    // A small pool of its own, closed soon after use. Not pooled at all (#1211), every check opened a brand-new
    // connection (TLS, login, a new server process): ~5 a second all day, which drained a B1ms server's CPU
    // credits. With the default pool settings each tenant DB and log DB it visits kept a connection open for
    // good and filled a small server (50 slots, 53300). This pool keeps at most two per database and closes
    // them after a few idle seconds: a tenant being copied reuses its connections, an idle one holds none.
    private const int PoolSize = 2;
    private const int PoolIdleSeconds = 10;

    private static NpgsqlConnectionStringBuilder Pooled(string connectionString) =>
        new(connectionString)
        {
            Pooling = true,
            MinPoolSize = 0,
            MaxPoolSize = PoolSize,
            ConnectionIdleLifetime = PoolIdleSeconds,
            ConnectionPruningInterval = 5,
            Timeout = 15
        };

    /// <summary>
    /// Closes the idle connections of this tenant's pools (tenant DB, writer and owner on the log DB). Called when the
    /// tenant's turn is over, so a round over many tenants holds only the ones being copied right now.
    /// </summary>
    public void ReleaseConnections(LogShipTarget target)
    {
        foreach (var cs in new[] { TenantConnection(target), WriterConnectionString(target), OwnerConnectionString(target) })
        {
            try
            {
                using var conn = new NpgsqlConnection(cs);
                NpgsqlConnection.ClearPool(conn);
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
            {
                // A pool that was never opened, or a bad stored string: nothing to close.
            }
        }
    }

    /// <summary>The tenant DB, from the shipper's small pool.</summary>
    internal static string TenantConnection(LogShipTarget target) =>
        Pooled(target.TenantConnectionString).ConnectionString;

    /// <summary>The writer login when configured, otherwise the tenant connection's own login. Small pool.</summary>
    public string WriterConnectionString(LogShipTarget target)
    {
        var b = Pooled(target.LogConnectionString);
        if (!string.IsNullOrWhiteSpace(options.WriterUsername))
        {
            b.Username = options.WriterUsername;
            b.Password = options.WriterPassword;
        }
        else
        {
            var tenant = new NpgsqlConnectionStringBuilder(target.TenantConnectionString);
            b.Username = tenant.Username;
            b.Password = tenant.Password;
        }
        return b.ConnectionString;
    }

    private static string OwnerConnectionString(LogShipTarget target)
    {
        var tenant = new NpgsqlConnectionStringBuilder(target.TenantConnectionString);
        var b = Pooled(target.LogConnectionString);
        b.Username = tenant.Username;
        b.Password = tenant.Password;
        return b.ConnectionString;
    }
}
