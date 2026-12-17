using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.ActivityLog.Infrastructure.Services;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>Outbox state per tenant, for the health check.</summary>
public sealed class LogShippingStatus
{
    public sealed record Tenant(long Waiting, DateTime? OldestUtc, string? LastError, DateTime CheckedAtUtc);

    private readonly ConcurrentDictionary<Guid, Tenant> _tenants = new();

    public DateTime? LastRoundUtc { get; set; }

    public IReadOnlyDictionary<Guid, Tenant> Tenants => _tenants;

    public void Set(Guid tenantId, Tenant state) => _tenants[tenantId] = state;

    public void Forget(IEnumerable<Guid> keep)
    {
        var set = keep.ToHashSet();
        foreach (var id in _tenants.Keys.Where(k => !set.Contains(k)).ToList())
            _tenants.TryRemove(id, out _);
    }
}

/// <summary>
/// Audit &amp; Logs: copies every tenant's outbox to its log database, every
/// <see cref="AuditLogDatabaseOptions.ShipIntervalSeconds"/> (one worker per API instance; instances never copy the
/// same row). A tenant with nothing to copy is checked less often (up to every 5 minutes, which still catches rows the
/// agents write), but one the API has just written outbox rows for is copied in the next round; one that fails waits
/// longer each time (up to 5 minutes). Connections come from a small pool that closes them after a few idle seconds
/// (see <see cref="LogShipper"/>), so an idle tenant holds none and a busy one reuses its own. Also: deletes shipped
/// rows after 7 days, copies hourly totals to the catalog every 5 minutes, and refreshes the backlog for the health
/// check every 5 minutes. Does nothing while Audit &amp; Logs is off.
/// </summary>
public sealed class LogShippingWorker(
    IServiceScopeFactory scopeFactory,
    IOptions<AuditLogDatabaseOptions> options,
    LogShippingStatus status,
    AuditWriteQueue writeQueue,
    ILogger<LogShippingWorker> logger) : BackgroundService
{
    private static readonly TimeSpan TenantListRefresh = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan MaxIdleWait = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan MaxFailureWait = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan CatalogTotalsEvery = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan HousekeepingEvery = TimeSpan.FromMinutes(5);
    // A tenant with nothing copied since the last refresh still gets its backlog and catalog totals refreshed this
    // often (rows that keep failing, totals the nightly job changed); otherwise only after rows were copied.
    private static readonly TimeSpan QuietRefreshEvery = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan CleanupEvery = TimeSpan.FromHours(1);

    private sealed class TenantState
    {
        public DateTime NextShipUtc;
        public int IdleRounds;
        public int Failures;
        public DateTime NextHousekeepingUtc;
        public DateTime NextCleanupUtc;
        public DateTime NextTotalsUtc;
        public DateTime TotalsSinceUtc = DateTime.UtcNow.AddHours(-2);
        public string? LastError;
        public bool CopiedSinceBacklog = true;
        public bool CopiedSinceTotals = true;
        public DateTime NextQuietBacklogUtc;
        public DateTime NextQuietTotalsUtc;
    }

    private readonly ConcurrentDictionary<Guid, TenantState> _state = new();
    private List<LogShipTarget> _targets = [];
    private DateTime _targetsLoadedUtc = DateTime.MinValue;
    private string? _catalogConnectionString;
    private bool _catalogWarned;
    private long _droppedReported;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var o = options.Value;
        if (!o.Enabled)
            return;

        var shipper = new LogShipper(o, logger);
        var interval = TimeSpan.FromSeconds(Math.Clamp(o.ShipIntervalSeconds, 1, 60));

        try
        {
            await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    await RoundAsync(shipper, interval, stoppingToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning(ex, "Audit log shipping round failed");
                }

                await Task.Delay(interval, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    private async Task RoundAsync(LogShipper shipper, TimeSpan interval, CancellationToken ct)
    {
        if (DateTime.UtcNow - _targetsLoadedUtc > TenantListRefresh)
            await LoadTargetsAsync(ct);

        ReportDroppedQueueItems();
        WakeTenantsWithNewRows();

        var now = DateTime.UtcNow;
        var due = _targets.Where(t => State(t.TenantId).NextShipUtc <= now).ToList();
        await Parallel.ForEachAsync(due, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = ct },
            async (target, token) => await TenantRoundAsync(shipper, target, interval, token));

        status.LastRoundUtc = DateTime.UtcNow;
    }

    private async Task TenantRoundAsync(LogShipper shipper, LogShipTarget target, TimeSpan interval, CancellationToken ct)
    {
        var s = State(target.TenantId);
        try
        {
            // Keep going while full batches come back (a backlog), at most 20 batches per round.
            LogShipResult result;
            var batches = 0;
            do
            {
                result = await shipper.ShipAsync(target, ct);
                batches++;
            } while (result.Taken >= options.Value.ShipBatchSize && batches < 20);

            s.Failures = 0;
            s.LastError = null;
            s.IdleRounds = result.Taken == 0 && batches == 1 ? s.IdleRounds + 1 : 0;
            if (result.Taken > 0 || batches > 1)
            {
                s.CopiedSinceBacklog = true;
                s.CopiedSinceTotals = true;
            }
            var wait = s.IdleRounds == 0
                ? interval
                : TimeSpan.FromTicks(Math.Min(MaxIdleWait.Ticks, interval.Ticks * (1L << Math.Min(s.IdleRounds, 8))));
            s.NextShipUtc = DateTime.UtcNow + wait;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            s.Failures++;
            s.LastError = ex.Message;
            var wait = TimeSpan.FromTicks(Math.Min(MaxFailureWait.Ticks, interval.Ticks * (1L << Math.Min(s.Failures, 8))));
            s.NextShipUtc = DateTime.UtcNow + wait;
            logger.LogWarning(ex, "Audit log copy failed for tenant {TenantId} ({Failures} in a row); next try in {Wait}",
                target.TenantId, s.Failures, wait);
        }

        await HousekeepingAsync(shipper, target, s, ct);

        // Close this tenant's connections now that its turn is over. Left to the idle timeout, a round over many
        // idle tenants held one per tenant for a few seconds at the same time and filled the B1ms server (53300).
        shipper.ReleaseConnections(target);
    }

    private async Task HousekeepingAsync(LogShipper shipper, LogShipTarget target, TenantState s, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        try
        {
            // Backlog for the health check: only when something was copied (or failed) since last time, or every
            // QuietRefreshEvery. A quiet tenant's backlog cannot have grown without the copier taking rows.
            if (now >= s.NextHousekeepingUtc
                && (s.CopiedSinceBacklog || s.Failures > 0 || now >= s.NextQuietBacklogUtc))
            {
                s.NextHousekeepingUtc = now + HousekeepingEvery;
                s.NextQuietBacklogUtc = now + QuietRefreshEvery;
                s.CopiedSinceBacklog = false;
                var (waiting, oldest) = await LogShipper.BacklogAsync(target, ct);
                status.Set(target.TenantId, new LogShippingStatus.Tenant(waiting, oldest, s.LastError, now));
            }

            if (now >= s.NextCleanupUtc)
            {
                s.NextCleanupUtc = now + CleanupEvery;
                await shipper.DeleteShippedAsync(target, ct);
            }

            // Catalog totals: only when rows were copied since the last sync, or every QuietRefreshEvery.
            if (now >= s.NextTotalsUtc && s.Failures == 0 && _catalogConnectionString is { } catalog
                && (s.CopiedSinceTotals || now >= s.NextQuietTotalsUtc))
            {
                s.NextQuietTotalsUtc = now + QuietRefreshEvery;
                s.CopiedSinceTotals = false;
                s.NextTotalsUtc = now + CatalogTotalsEvery;
                var since = s.TotalsSinceUtc;
                await shipper.SyncCatalogTotalsAsync(target, catalog, since.AddMinutes(-1), ct);
                s.TotalsSinceUtc = now;
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable && !_catalogWarned)
        {
            _catalogWarned = true;
            logger.LogWarning("catalog.TenantLogHourlyTotals is missing: run scripts/2026-12-14_catalog_audit_log_database.sql.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogDebug(ex, "Audit log housekeeping failed for tenant {TenantId}", target.TenantId);
        }
    }

    private async Task LoadTargetsAsync(CancellationToken ct)
    {
        using var scope = scopeFactory.CreateScope();
        var factory = scope.ServiceProvider.GetRequiredService<IDbContextFactory<CatalogDbContext>>();
        await using var db = await factory.CreateDbContextAsync(ct);
        _catalogConnectionString ??= db.Database.GetConnectionString();

        var list = new List<LogShipTarget>();
        try
        {
            await using var conn = new NpgsqlConnection(_catalogConnectionString);
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                SELECT "Id", "Environment", "ConnectionString", "LogConnectionString"
                FROM catalog."Tenants"
                WHERE "IsActive" AND "LogConnectionString" IS NOT NULL AND "ConnectionString" IS NOT NULL
                """, conn);
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
                list.Add(new LogShipTarget(
                    reader.GetGuid(0),
                    reader.IsDBNull(1) ? "live" : reader.GetString(1),
                    reader.GetString(2),
                    reader.GetString(3)));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            if (!_catalogWarned)
                logger.LogWarning("catalog.Tenants has no LogConnectionString column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
            _catalogWarned = true;
        }

        _targets = list;
        _targetsLoadedUtc = DateTime.UtcNow;
        status.Forget(list.Select(t => t.TenantId));
        foreach (var id in _state.Keys.Where(k => list.All(t => t.TenantId != k)).ToList())
            _state.TryRemove(id, out _);
    }

    /// <summary>Tenants the API has just written outbox rows for are copied this round, even while backing off.</summary>
    private void WakeTenantsWithNewRows()
    {
        var written = writeQueue.TakeOutboxWritten();
        if (written.Count == 0)
            return;
        var keys = written.ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var target in _targets)
        {
            if (!keys.Contains(AuditWriteQueue.DatabaseKey(target.TenantConnectionString)))
                continue;
            var s = State(target.TenantId);
            if (s.Failures > 0)
                continue; // a failing tenant keeps its back-off
            s.IdleRounds = 0;
            s.NextShipUtc = DateTime.MinValue;
        }
    }

    private void ReportDroppedQueueItems()
    {
        var dropped = writeQueue.Dropped;
        if (dropped > _droppedReported)
        {
            logger.LogWarning("Audit write queue was full: {Count} events were dropped ({Total} since start)",
                dropped - _droppedReported, dropped);
            _droppedReported = dropped;
        }
    }

    private TenantState State(Guid tenantId) => _state.GetOrAdd(tenantId, _ => new TenantState());
}

/// <summary>Degraded when a tenant's oldest unshipped audit row is older than 10 minutes.</summary>
public sealed class LogShippingHealthCheck(LogShippingStatus status, IOptions<AuditLogDatabaseOptions> options) : IHealthCheck
{
    // An idle tenant is checked every 5 minutes and its backlog refreshed every 5, so rows the agents write can
    // honestly wait up to ~10 minutes before they count as late.
    public static readonly TimeSpan MaxAge = TimeSpan.FromMinutes(10);

    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        if (!options.Value.Enabled)
            return Task.FromResult(HealthCheckResult.Healthy("Audit & Logs is off"));

        var now = DateTime.UtcNow;
        var late = status.Tenants
            .Where(t => t.Value.OldestUtc is { } oldest && now - oldest > MaxAge)
            .ToList();
        var data = new Dictionary<string, object>
        {
            ["tenants"] = status.Tenants.Count,
            ["waiting"] = status.Tenants.Sum(t => t.Value.Waiting),
            ["late_tenants"] = late.Count
        };

        return Task.FromResult(late.Count == 0
            ? HealthCheckResult.Healthy("Audit log copy is up to date", data)
            : HealthCheckResult.Degraded(
                $"{late.Count} tenant(s) have audit rows waiting more than {MaxAge.TotalMinutes:0} minutes", data: data));
    }
}
