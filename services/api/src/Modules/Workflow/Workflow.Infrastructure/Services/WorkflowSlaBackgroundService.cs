using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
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
                var fired = await services.GetRequiredService<WorkflowSlaTimerService>().RunAsync(cancellationToken);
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
    /// The tenant's connection string without pooling, for the SLA work only. A pass visits every active
    /// tenant database in turn; with pooling, each one kept its connection open for 20–30 s afterwards, so
    /// one pass held up to one connection per tenant at the same time and filled the small nonprod server
    /// (Postgres 53300, 13 Nov). Unpooled, each connection closes when the SLA work disposes it, so a pass
    /// holds about one at a time. User requests keep their pooled connections.
    /// </summary>
    internal static string ForSlaPass(string tenantConnectionString) =>
        new NpgsqlConnectionStringBuilder(tenantConnectionString) { Pooling = false }.ConnectionString;
}
