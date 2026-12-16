using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>What one pass did for one tenant.</summary>
public sealed record EventLogCopyResult(Guid TenantId, int Copied, bool Finished, string? Skipped = null);

/// <summary>
/// Audit &amp; Logs: copies the old Event Log (<c>activitylog."EventLogs"</c>) of the live period (12 months App, 3 months
/// Sandbox, from the log database's <c>audit.retention</c>) into the tenant's outbox, so the log worker moves it to the
/// customer's log database and Settings › Audit &amp; Logs shows the history from day one.
/// <list type="bullet">
/// <item>It copies only rows from before live copying began (the first outbox row the Event Log writer made), so no row
/// is copied twice. Each outbox row also keeps the Event Log row's id.</item>
/// <item>Progress is kept in <c>activitylog."AuditEventLogCopy"</c> (one row per tenant DB): a restart resumes, a finished
/// tenant is never copied again.</item>
/// <item>Gentle: at most <see cref="RowsPerPass"/> rows per tenant per pass, and a tenant whose outbox already has more than
/// <see cref="MaxBacklog"/> rows waiting is left for the next pass (every 10 minutes until every tenant is done).</item>
/// <item>The log database keeps only last month onwards ready, so the older monthly partitions of <c>audit.events</c>
/// are created first.</item>
/// </list>
/// Does nothing while <c>AuditLogDatabase:Enabled</c> or <c>AuditLogDatabase:CopyOldEventLogs</c> is off.
/// </summary>
public sealed class EventLogCopyService(
    IServiceScopeFactory scopeFactory,
    IHostApplicationLifetime lifetime,
    IOptions<AuditLogDatabaseOptions> options,
    ILogger<EventLogCopyService> logger) : BackgroundService
{
    public const int BatchSize = 2_000;
    public const int RowsPerPass = 50_000;
    public const int MaxBacklog = 10_000;
    private static readonly TimeSpan PassInterval = TimeSpan.FromMinutes(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Enabled || !options.Value.CopyOldEventLogs)
            return;
        try
        {
            var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            lifetime.ApplicationStarted.Register(() => started.TrySetResult());
            stoppingToken.Register(() => started.TrySetCanceled(stoppingToken));
            await started.Task;
            // After the log database backfill (90 s) has had its turn.
            await Task.Delay(TimeSpan.FromMinutes(3), stoppingToken);

            while (!stoppingToken.IsCancellationRequested)
            {
                bool allDone;
                using (var scope = scopeFactory.CreateScope())
                    allDone = await scope.ServiceProvider.GetRequiredService<EventLogCopier>().RunPassAsync(stoppingToken);
                if (allDone)
                {
                    logger.LogInformation("Audit & Logs: the old Event Log of every tenant has been copied.");
                    return;
                }
                await Task.Delay(PassInterval, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Audit & Logs: copying the old Event Log stopped.");
        }
    }
}

/// <summary>The work of <see cref="EventLogCopyService"/>, per tenant (also used by the tests).</summary>
public sealed class EventLogCopier(
    IDbContextFactory<CatalogDbContext> catalog,
    IActivityLogSchemaService schema,
    ILogger<EventLogCopier> logger)
{
    internal const string MarkerDdl =
        """
        CREATE TABLE IF NOT EXISTS activitylog."AuditEventLogCopy" (
            "Id"            integer      NOT NULL DEFAULT 1,
            "CopyFrom"      timestamptz  NOT NULL,   -- start of the live period when the copy began
            "CopyBefore"    timestamptz  NOT NULL,   -- when the copy began: later rows went to the outbox live
            "AfterAt"       timestamptz  NULL,       -- last copied row (CreatedAtUtc, Id)
            "AfterId"       uuid         NULL,
            "Copied"        bigint       NOT NULL DEFAULT 0,
            "StartedAtUtc"  timestamptz  NOT NULL DEFAULT now(),
            "FinishedAtUtc" timestamptz  NULL,
            CONSTRAINT "PK_AuditEventLogCopy" PRIMARY KEY ("Id"),
            CONSTRAINT "CK_AuditEventLogCopy_One" CHECK ("Id" = 1)
        );
        """;

    /// <summary>One pass over every tenant with a log database. True when every tenant is finished.</summary>
    public async Task<bool> RunPassAsync(CancellationToken ct)
    {
        var tenants = await ReadTenantsAsync(ct);
        var allDone = true;
        foreach (var t in tenants)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var result = await CopyTenantAsync(t.TenantId, t.Environment, t.TenantConnectionString, t.LogConnectionString, ct);
                allDone &= result.Finished;
                if (result.Copied > 0 || result.Skipped is not null)
                    logger.LogInformation("Audit & Logs: copied {Copied} old Event Log row(s) of tenant {TenantId}{Done}{Skipped}.",
                        result.Copied, t.TenantId, result.Finished ? " (finished)" : "", result.Skipped is null ? "" : $" ({result.Skipped})");
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                allDone = false;
                logger.LogWarning(ex, "Audit & Logs: copying the old Event Log of tenant {TenantId} failed; it is tried again later.", t.TenantId);
            }
        }
        return allDone;
    }

    /// <summary>
    /// Not pooled: a pass visits every tenant database, and a pool would keep one connection open per tenant for minutes,
    /// which fills a small server (53300).
    /// </summary>
    internal static string TenantCopyConnection(string tenantConnectionString) =>
        new NpgsqlConnectionStringBuilder(SaaSApp.Catalog.TenantConnectionPool.WithoutPooling(tenantConnectionString))
            { Enlist = false }.ConnectionString;

    /// <summary>Copies up to <paramref name="maxRows"/> rows of one tenant. Safe to run again (resumes).</summary>
    public async Task<EventLogCopyResult> CopyTenantAsync(Guid tenantId, string environment, string tenantConnectionString,
        string logConnectionString, CancellationToken ct, int maxRows = EventLogCopyService.RowsPerPass)
    {
        var env = string.Equals(environment, "sandbox", StringComparison.OrdinalIgnoreCase) ? "sandbox" : "app";
        var tenantCs = TenantCopyConnection(tenantConnectionString);

        await using var conn = new NpgsqlConnection(tenantCs);
        await conn.OpenAsync(ct);

        if (await ScalarAsync(conn, "SELECT to_regclass('activitylog.\"EventLogs\"') IS NOT NULL", ct) is not true)
            return new EventLogCopyResult(tenantId, 0, true, "no Event Log");

        await ExecAsync(conn, MarkerDdl, ct);
        await using (var done = new NpgsqlCommand("""SELECT "FinishedAtUtc" IS NOT NULL FROM activitylog."AuditEventLogCopy" WHERE "Id" = 1""", conn))
            if (await done.ExecuteScalarAsync(ct) is true)
                return new EventLogCopyResult(tenantId, 0, true);

        await schema.ApplyAuditOutboxSchemaAsync(tenantCs, ct);

        // Start: the live period from the log database, and the older partitions it needs. The copy stops where live
        // copying began: the Event Log writer saves a row and its outbox row in one transaction, so every Event Log row
        // from the first live outbox row on is already on its way (copying it again could double it, as its time may
        // differ by a microsecond).
        if (await ScalarAsync(conn, """SELECT count(*) FROM activitylog."AuditEventLogCopy" """, ct) is 0L)
        {
            var copyFrom = await PrepareLogDatabaseAsync(tenantConnectionString, logConnectionString, env, ct);
            await using var start = new NpgsqlCommand(
                """
                INSERT INTO activitylog."AuditEventLogCopy" ("Id", "CopyFrom", "CopyBefore")
                SELECT 1, @from, least(now(), (SELECT min("CreatedAtUtc") FROM activitylog."AuditOutbox"
                                               WHERE "Kind" = 'event' AND "Payload"->>'source' = 'api'))
                ON CONFLICT ("Id") DO NOTHING
                """, conn);
            start.Parameters.AddWithValue("from", copyFrom);
            await start.ExecuteNonQueryAsync(ct);
        }

        if (await ScalarAsync(conn, """SELECT count(*) FROM activitylog."AuditOutbox" WHERE "ShippedAtUtc" IS NULL""", ct) is long backlog
            && backlog > EventLogCopyService.MaxBacklog)
            return new EventLogCopyResult(tenantId, 0, false, $"outbox backlog {backlog}, later");

        var copied = 0;
        while (copied < maxRows)
        {
            ct.ThrowIfCancellationRequested();
            await using var tx = await conn.BeginTransactionAsync(ct);
            DateTime copyFrom, copyBefore;
            DateTime? afterAt;
            Guid? afterId;
            await using (var m = new NpgsqlCommand(
                """SELECT "CopyFrom", "CopyBefore", "AfterAt", "AfterId" FROM activitylog."AuditEventLogCopy" WHERE "Id" = 1 FOR UPDATE""", conn, tx))
            await using (var r = await m.ExecuteReaderAsync(ct))
            {
                await r.ReadAsync(ct);
                copyFrom = r.GetDateTime(0);
                copyBefore = r.GetDateTime(1);
                afterAt = r.IsDBNull(2) ? null : r.GetDateTime(2);
                afterId = r.IsDBNull(3) ? null : r.GetGuid(3);
            }

            var batch = await ReadBatchAsync(conn, tx, tenantId, copyFrom, copyBefore, afterAt, afterId,
                Math.Min(EventLogCopyService.BatchSize, maxRows - copied), ct);
            if (batch.Count == 0)
            {
                await ExecAsync(conn, """UPDATE activitylog."AuditEventLogCopy" SET "FinishedAtUtc" = now() WHERE "Id" = 1""", ct, tx);
                await tx.CommitAsync(ct);
                return new EventLogCopyResult(tenantId, copied, true);
            }

            await AuditOutbox.AddManyAsync(conn, tx, batch.Select(AuditOutbox.FromEventLog).ToList(), ct);
            await using (var u = new NpgsqlCommand(
                """
                UPDATE activitylog."AuditEventLogCopy"
                SET "AfterAt" = @at, "AfterId" = @id, "Copied" = "Copied" + @n WHERE "Id" = 1
                """, conn, tx))
            {
                u.Parameters.AddWithValue("at", DateTime.SpecifyKind(batch[^1].CreatedAtUtc, DateTimeKind.Utc));
                u.Parameters.AddWithValue("id", batch[^1].Id);
                u.Parameters.AddWithValue("n", (long)batch.Count);
                await u.ExecuteNonQueryAsync(ct);
            }
            await tx.CommitAsync(ct);
            copied += batch.Count;
        }
        return new EventLogCopyResult(tenantId, copied, false);
    }

    private static async Task<List<EventLogEntry>> ReadBatchAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid tenantId,
        DateTime copyFrom, DateTime copyBefore, DateTime? afterAt, Guid? afterId, int limit, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT "Id", "TenantId", "UserId", "UserDisplayName", "UserEmail", "EventTitle", "EventType", "Category",
                   "Severity", "IpAddress", "HttpMethod", "Path", "StatusCode", "CorrelationId", "CreatedAtUtc"
            FROM activitylog."EventLogs"
            WHERE "CreatedAtUtc" >= @from AND "CreatedAtUtc" < @before
              {(afterAt is null ? "" : """AND ("CreatedAtUtc", "Id") > (@afterAt, @afterId)""")}
            ORDER BY "CreatedAtUtc", "Id"
            LIMIT {limit}
            """, conn, tx);
        cmd.Parameters.AddWithValue("from", copyFrom);
        cmd.Parameters.AddWithValue("before", copyBefore);
        if (afterAt is not null)
        {
            cmd.Parameters.AddWithValue("afterAt", afterAt.Value);
            cmd.Parameters.AddWithValue("afterId", afterId!.Value);
        }
        var list = new List<EventLogEntry>(limit);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new EventLogEntry(
                r.GetGuid(0), r.IsDBNull(1) ? tenantId : r.GetGuid(1), r.IsDBNull(2) ? null : r.GetGuid(2), Str(r, 3), Str(r, 4),
                Str(r, 5) ?? "", Str(r, 6) ?? "", Str(r, 7) ?? "", Str(r, 8) ?? "info", Str(r, 9), Str(r, 10), Str(r, 11),
                r.IsDBNull(12) ? null : r.GetInt32(12), Str(r, 13), DateTime.SpecifyKind(r.GetDateTime(14), DateTimeKind.Utc)));
        return list;
    }

    /// <summary>
    /// Start of the live period for this environment (first day of the month, <c>live_months</c> back), after creating the
    /// monthly <c>audit.events</c> partitions from there on. Uses the owner role, like the nightly job.
    /// </summary>
    private static async Task<DateTime> PrepareLogDatabaseAsync(string tenantConnectionString, string logConnectionString, string env,
        CancellationToken ct)
    {
        var log = new NpgsqlConnectionStringBuilder(logConnectionString);
        var owner = new NpgsqlConnectionStringBuilder(tenantConnectionString)
            { Host = log.Host, Port = log.Port, Database = log.Database, Pooling = false, Enlist = false };
        await using var conn = new NpgsqlConnection(owner.ConnectionString);
        await conn.OpenAsync(ct);
        await ExecAsync(conn, $"SET ROLE {LogDatabaseCreator.OwnerRole}", ct);
        await ExecAsync(conn, "SELECT audit.ensure_partitions(3)", ct);

        await using var liveCmd = new NpgsqlCommand(
            "SELECT live_months FROM audit.retention WHERE table_name = 'events' AND environment = @env", conn);
        liveCmd.Parameters.AddWithValue("env", env);
        var live = await liveCmd.ExecuteScalarAsync(ct) is int months ? months : env == "sandbox" ? 3 : 12;

        // Same bounds as audit.ensure_partitions: from the first of the month, live_months back, to last month.
        var statements = new List<string>();
        await using (var plan = new NpgsqlCommand(
            """
            SELECT format('CREATE TABLE IF NOT EXISTS audit.%I PARTITION OF audit.%I FOR VALUES FROM (%L) TO (%L)',
                          'events_' || @env || '_' || to_char(m, 'YYYY_MM'), 'events_' || @env,
                          m::date::timestamptz, (m + interval '1 month')::date::timestamptz)
            FROM generate_series(date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => @live),
                                 date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month',
                                 interval '1 month') AS m
            """, conn))
        {
            plan.Parameters.AddWithValue("env", env);
            plan.Parameters.AddWithValue("live", live);
            await using var r = await plan.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                statements.Add(r.GetString(0));
        }
        foreach (var sql in statements)
            await ExecAsync(conn, sql, ct);

        var now = DateTime.UtcNow;
        return new DateTime(now.Year, now.Month, 1, 0, 0, 0, DateTimeKind.Utc).AddMonths(-live);
    }

    private sealed record Target(Guid TenantId, string Environment, string TenantConnectionString, string LogConnectionString);

    private async Task<List<Target>> ReadTenantsAsync(CancellationToken ct)
    {
        var list = new List<Target>();
        await using var db = await catalog.CreateDbContextAsync(ct);
        await using var conn = new NpgsqlConnection(db.Database.GetConnectionString());
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Id", "Environment", "ConnectionString", "LogConnectionString" FROM catalog."Tenants"
            WHERE "IsActive" AND "LogConnectionString" IS NOT NULL AND "ConnectionString" IS NOT NULL
            ORDER BY "CreatedAtUtc"
            """, conn);
        try
        {
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
                list.Add(new Target(r.GetGuid(0), r.IsDBNull(1) ? "live" : r.GetString(1), r.GetString(2), r.GetString(3)));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            logger.LogWarning("catalog.Tenants has no LogConnectionString column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
        }
        return list;
    }

    private static string? Str(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetString(i);

    private static async Task<object?> ScalarAsync(NpgsqlConnection conn, string sql, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(sql, conn);
        return await cmd.ExecuteScalarAsync(ct);
    }

    private static async Task ExecAsync(NpgsqlConnection conn, string sql, CancellationToken ct, NpgsqlTransaction? tx = null)
    {
        await using var cmd = new NpgsqlCommand(sql, conn, tx) { CommandTimeout = 120 };
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
