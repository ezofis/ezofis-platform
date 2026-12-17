using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The SLA mail process: on a timer inside the API (not Hangfire), for each active tenant runs
/// <see cref="WorkflowSlaTimerService"/> (create + fire due SLA timers) and then
/// <see cref="WorkflowSlaOutboxSender"/> (send queued emails/SMS). Work per pass is capped by the batch
/// sizes, and rows are claimed with SKIP LOCKED, so several API instances can run it safely.
/// Always runs for every active tenant; on unless <c>WorkflowSla:Enabled</c> is explicitly false.
/// </summary>
public sealed class WorkflowSlaBackgroundService : BackgroundService
{
    /// <summary>The user SLA timers act as (escalations, moves). A forward by it is an SLA escalation.</summary>
    internal static readonly Guid SystemUserId = Guid.Parse("00000000-0000-0000-0000-000000000001");

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly WorkflowSlaOptions _options;
    private readonly ILogger<WorkflowSlaBackgroundService> _logger;

    public WorkflowSlaBackgroundService(
        IServiceScopeFactory scopeFactory,
        IOptions<WorkflowSlaOptions> options,
        ILogger<WorkflowSlaBackgroundService> logger)
    {
        _scopeFactory = scopeFactory;
        _options = options.Value;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var interval = TimeSpan.FromSeconds(Math.Max(15, _options.IntervalSeconds));
        _logger.LogInformation("Workflow SLA mail process started (every {Seconds}s, no Hangfire).", interval.TotalSeconds);

        // Let the API finish starting before the first pass.
        await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);

        using var timer = new PeriodicTimer(interval);
        do
        {
            try
            {
                await RunPassAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Workflow SLA pass failed.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    private async Task RunPassAsync(CancellationToken cancellationToken)
    {
        List<(Guid Id, string Name)> tenants;
        using (var catalogScope = _scopeFactory.CreateScope())
        await using (var catalog = await catalogScope.ServiceProvider
                         .GetRequiredService<IDbContextFactory<CatalogDbContext>>()
                         .CreateDbContextAsync(cancellationToken))
        {
            tenants = (await catalog.Tenants
                    .AsNoTracking()
                    .Where(t => t.IsActive)
                    .Select(t => new { t.Id, t.Name })
                    .ToListAsync(cancellationToken))
                .Select(t => (t.Id, t.Name ?? t.Id.ToString("D")))
                .ToList();
            tenants = await UnlockedTenantsAsync(
                catalogScope.ServiceProvider.GetRequiredService<ITenantLockCheck>(), tenants, _logger, cancellationToken);
        }

        foreach (var (tenantId, tenantName) in tenants)
        {
            cancellationToken.ThrowIfCancellationRequested();

            // No SLA at all last time: not visited again for a while (a workflow save or publish wakes it).
            if (WorkflowSlaTenantGate.IsQuiet(tenantId, DateTimeOffset.UtcNow))
                continue;

            // Tenant services (including the connection resolver) are scoped: one scope per tenant.
            using var scope = _scopeFactory.CreateScope();
            var services = scope.ServiceProvider;
            var connectionString = await services.GetRequiredService<ITenantConnectionStringResolver>()
                .GetConnectionStringAsync(tenantId, cancellationToken);
            if (string.IsNullOrWhiteSpace(connectionString))
                continue;

            services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(ForSlaPass(connectionString));
            var jobContext = services.GetRequiredService<JobExecutionContext>();
            jobContext.Set(tenantId, SystemUserId);
            try
            {
                var timers = services.GetRequiredService<WorkflowSlaTimerService>();
                var fired = await timers.RunAsync(cancellationToken);
                if (timers.NothingToDo)
                {
                    WorkflowSlaTenantGate.MarkQuiet(tenantId, DateTimeOffset.UtcNow);
                    continue;
                }
                var sent = await services.GetRequiredService<WorkflowSlaOutboxSender>().RunAsync(cancellationToken);
                if (fired > 0 || sent > 0)
                    _logger.LogInformation("Workflow SLA {TenantName}: fired {Fired} rule(s), sent {Sent} message(s).", tenantName, fired, sent);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Workflow SLA failed for tenant {TenantId} ({TenantName}).", tenantId, tenantName);
            }
            finally
            {
                jobContext.Clear();
                // Close this tenant's SLA connections now that its turn is over. Left to the idle timeout, a pass over
                // many tenants held one per tenant for a few seconds at the same time and filled the B1ms server (53300).
                using (var pooled = new NpgsqlConnection(ForSlaPass(connectionString)))
                    NpgsqlConnection.ClearPool(pooled);
            }
        }
    }

    /// <summary>
    /// The tenants this pass visits: not those whose trial has ended (locked). Their timers are not fired while locked;
    /// after an upgrade, timers more than <c>MaxLateMinutes</c> overdue are skipped, so missed reminders are not sent.
    /// </summary>
    internal static Task<List<(Guid Id, string Name)>> UnlockedTenantsAsync(
        ITenantLockCheck lockCheck, List<(Guid Id, string Name)> tenants, ILogger logger, CancellationToken cancellationToken) =>
        lockCheck.WithoutLockedAsync(tenants, t => t.Id, logger, "Workflow SLA", cancellationToken);

    /// <summary>
    /// The tenant's connection string for the SLA work only: a pool of its own that closes connections after
    /// <see cref="PoolIdleSeconds"/> idle seconds. A pass visits every active tenant database in turn. With the usual
    /// pool settings each one kept its connection open for 20–30 s afterwards and one pass filled the small nonprod
    /// server (Postgres 53300, 13 Nov). Unpooled, every step of every tenant opened a brand-new connection every
    /// minute (TLS, login, a new server process), which used up a B1ms server's CPU credits. This way the steps of
    /// one tenant reuse a connection, and it closes soon after the pass moves on. User requests keep their own pool.
    /// </summary>
    internal static string ForSlaPass(string tenantConnectionString) =>
        new NpgsqlConnectionStringBuilder(tenantConnectionString)
        {
            Pooling = true,
            MinPoolSize = 0,
            // An upper bound, not a reservation: firing a timer can open a few connections while the timer's own is in use.
            MaxPoolSize = 10,
            ConnectionIdleLifetime = PoolIdleSeconds,
            ConnectionPruningInterval = 5
        }.ConnectionString;

    internal const int PoolIdleSeconds = 10;
}
