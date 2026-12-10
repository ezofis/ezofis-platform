using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Options;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>Builds a <see cref="RetentionTenantRunner"/> from the request/tenant scope's services.</summary>
internal sealed class RetentionRunnerFactory(
    IStaticRepositoryProvisioner provisioner,
    IRepositoryFileStorage fileStorage,
    IDbContextFactory<CatalogDbContext> catalog,
    IOptions<RetentionOptions> options,
    TimeProvider clock)
{
    public RetentionOptions Options => options.Value;

    public RetentionTenantRunner Create() => new(provisioner.GetRepositoryAsync, CreatePurge(), options.Value, clock);

    public RetentionPurgeService CreatePurge() => new(
        // Retention only removes files from EZOFIS storage (other storage is skipped), which needs just the code.
        (tenantId, path, provider, ct) => fileStorage.DeleteAsync(tenantId, path, StorageRef.From(provider), ct),
        RevokeSharesAsync);

    public Task<RepositoryDetailDto?> LoadRepositoryAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken) =>
        provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);

    private async Task RevokeSharesAsync(Guid tenantId, Guid itemId, CancellationToken cancellationToken)
    {
        await using var db = await catalog.CreateDbContextAsync(cancellationToken);
        await db.RepositoryItemShares
            .Where(s => s.SourceTenantId == tenantId && s.SourceItemId == itemId && s.Status == ShareStatuses.Active)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.Status, ShareStatuses.Revoked), cancellationToken);
    }
}

/// <summary>An admin's "Delete permanently" on one archived or binned document (needs <c>Retention:PurgeEnabled</c>).</summary>
internal sealed class RetentionDeleteNowService(
    RetentionRunnerFactory factory,
    ITenantConnectionProvider connectionProvider) : IRetentionDeleteNowService
{
    public async Task<RetentionDecisionResult> DeleteNowAsync(
        Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default)
    {
        if (!factory.Options.PurgeEnabled)
            return new RetentionDecisionResult(itemId, "disabled",
                "Permanent deletion is switched off in this environment (Retention:PurgeEnabled).");
        var repository = await factory.LoadRepositoryAsync(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        var connectionString = connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);
        var (outcome, message) = await factory.CreatePurge()
            .PurgeItemNowAsync(connection, tenantId, repository, itemId, userId, cancellationToken);
        return new RetentionDecisionResult(itemId, outcome, message);
    }
}

/// <summary>"Run now" for the current tenant (admin, only when <c>Retention:AllowManualRun</c> is on).</summary>
internal sealed class RetentionManualRunService(
    RetentionRunnerFactory factory,
    ITenantConnectionProvider connectionProvider) : IRetentionManualRunService
{
    public async Task<RetentionRunSummary> RunNowAsync(Guid tenantId, bool dryRun, Guid? userId, CancellationToken cancellationToken = default)
    {
        if (!factory.Options.AllowManualRun)
            throw new InvalidOperationException("Manual retention runs are switched off (Retention:AllowManualRun).");

        var connectionString = connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        // Practice mode in the settings always wins: a request cannot make a dry-run environment change documents.
        return await factory.Create().RunAsync(connection, tenantId, dryRun || factory.Options.DryRun, manual: true, cancellationToken);
    }
}

/// <summary>
/// The daily folder-retention sweep, on a timer inside the API like the SLA process (no Hangfire). Each tick, once
/// the UTC hour reaches <c>RunHourUtc</c>, every allowed active tenant is visited one at a time in its own scope with
/// an unpooled connection; today's run row makes sure each tenant is swept once per day even with several API
/// instances. Registered only when <c>Retention:Enabled</c> is true (default false).
/// </summary>
public sealed class RetentionBackgroundService : BackgroundService
{
    private static readonly Guid SystemUserId = Guid.Parse("00000000-0000-0000-0000-000000000001");

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly RetentionOptions _options;
    private readonly IHostEnvironment _environment;
    private readonly TimeProvider _clock;
    private readonly ILogger<RetentionBackgroundService> _logger;
    private readonly Dictionary<Guid, DateOnly> _doneToday = new();

    public RetentionBackgroundService(
        IServiceScopeFactory scopeFactory,
        IOptions<RetentionOptions> options,
        IHostEnvironment environment,
        TimeProvider clock,
        ILogger<RetentionBackgroundService> logger)
    {
        _scopeFactory = scopeFactory;
        _options = options.Value;
        _environment = environment;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>Why the sweep must not run in this process, or null when it may. Pure, for tests.</summary>
    internal static string? RefusalReason(RetentionOptions options, bool isDevelopment)
    {
        if (isDevelopment && options.TenantAllowList.Length == 0)
            return "Retention sweep is enabled but Retention:TenantAllowList is empty; in Development it never sweeps all tenants.";
        if (isDevelopment && options.TenantAllowList.Any(t => !Guid.TryParse(t, out _)))
            return "Retention:TenantAllowList must hold tenant ids (GUIDs).";
        return null;
    }

    internal static bool IsAllowed(RetentionOptions options, Guid tenantId) =>
        options.TenantAllowList.Length == 0
        || options.TenantAllowList.Any(t => Guid.TryParse(t, out var id) && id == tenantId);

    /// <summary>
    /// The tenants a pass sweeps: not those whose trial has ended (locked). Retention pauses while locked and picks up
    /// again at the next daily run after an upgrade.
    /// </summary>
    internal static Task<List<(Guid Id, string Name)>> UnlockedTenantsAsync(
        ITenantLockCheck lockCheck, List<(Guid Id, string Name)> tenants, ILogger logger, CancellationToken cancellationToken) =>
        lockCheck.WithoutLockedAsync(tenants, t => t.Id, logger, "Folder retention", cancellationToken);

    internal static bool IsDue(DateTimeOffset utcNow, int runHourUtc) => utcNow.UtcDateTime.Hour >= Math.Clamp(runHourUtc, 0, 23);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var refusal = RefusalReason(_options, _environment.IsDevelopment());
        if (refusal != null)
        {
            _logger.LogWarning("{Reason} Nothing will run.", refusal);
            return;
        }

        var interval = TimeSpan.FromSeconds(Math.Max(60, _options.IntervalSeconds));
        _logger.LogInformation(
            "Folder retention sweep started (every {Seconds}s from {Hour}:00 UTC, dryRun={DryRun}, purge={Purge}, tenants={Tenants}).",
            interval.TotalSeconds, _options.RunHourUtc, _options.DryRun, _options.PurgeEnabled,
            _options.TenantAllowList.Length == 0 ? "all active" : string.Join(",", _options.TenantAllowList));

        await Task.Delay(TimeSpan.FromSeconds(30), stoppingToken);
        using var timer = new PeriodicTimer(interval);
        do
        {
            try
            {
                if (IsDue(_clock.GetUtcNow(), _options.RunHourUtc))
                    await RunPassAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Folder retention pass failed.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    private async Task RunPassAsync(CancellationToken cancellationToken)
    {
        var today = DateOnly.FromDateTime(_clock.GetUtcNow().UtcDateTime);
        List<(Guid Id, string Name)> tenants;
        using (var catalogScope = _scopeFactory.CreateScope())
        await using (var catalog = await catalogScope.ServiceProvider
                         .GetRequiredService<IDbContextFactory<CatalogDbContext>>()
                         .CreateDbContextAsync(cancellationToken))
        {
            tenants = (await catalog.Tenants.AsNoTracking().Where(t => t.IsActive)
                    .Select(t => new { t.Id, t.Name }).ToListAsync(cancellationToken))
                .Where(t => IsAllowed(_options, t.Id))
                .Select(t => (t.Id, t.Name ?? t.Id.ToString("D")))
                .ToList();
            tenants = await UnlockedTenantsAsync(
                catalogScope.ServiceProvider.GetRequiredService<ITenantLockCheck>(), tenants, _logger, cancellationToken);
        }

        foreach (var (tenantId, tenantName) in tenants)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_doneToday.TryGetValue(tenantId, out var done) && done == today)
                continue;

            using var scope = _scopeFactory.CreateScope();
            var services = scope.ServiceProvider;
            var connectionString = await services.GetRequiredService<ITenantConnectionStringResolver>()
                .GetConnectionStringAsync(tenantId, cancellationToken);
            if (string.IsNullOrWhiteSpace(connectionString))
                continue;

            // Unpooled, as in the SLA pass: a pass visits every tenant DB in turn and must not keep each one open.
            var unpooled = new NpgsqlConnectionStringBuilder(connectionString) { Pooling = false }.ConnectionString;
            services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(unpooled);
            var jobContext = services.GetRequiredService<JobExecutionContext>();
            jobContext.Set(tenantId, SystemUserId);
            try
            {
                await using var connection = new NpgsqlConnection(unpooled);
                await connection.OpenAsync(cancellationToken);
                var summary = await services.GetRequiredService<RetentionRunnerFactory>().Create()
                    .RunAsync(connection, tenantId, _options.DryRun, manual: false, cancellationToken);
                _doneToday[tenantId] = today;
                if (summary.Status == "done")
                    _logger.LogInformation(
                        "Retention {TenantName}: {Folders} folder(s), {Hidden} hidden, {Trashed} binned, {Queued} queued, {Held} held, {DryRun} dry-run match(es), {Purged} purged ({PurgeSkipped} skipped, {PurgeFailed} failed), {Notices} notice(s).",
                        tenantName, summary.Folders, summary.Hidden, summary.Trashed, summary.Queued, summary.Held,
                        summary.DryRunMatches, summary.Purged, summary.PurgeSkipped, summary.PurgeFailed, summary.NoticesSent);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Retention failed for tenant {TenantId} ({TenantName}).", tenantId, tenantName);
            }
            finally
            {
                jobContext.Clear();
            }
        }
    }
}
