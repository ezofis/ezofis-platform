using Microsoft.EntityFrameworkCore;
using Npgsql;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Persistence;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services;

/// <summary>
/// Sign-in finds a user's organizations by username through <c>catalog.UserTenants."LoginName"</c>. Users created before that
/// column existed have their username only in their tenant's <c>users.Users</c>, so once after each start this copies those
/// usernames to the catalog. It only writes rows whose username differs, does nothing until
/// <c>scripts/2026-12-07_catalog_usertenants_loginname.sql</c> has added the column, and is switched off with
/// <c>UserTenantLoginNameBackfill:Enabled = false</c>.
/// </summary>
public sealed class UserTenantLoginNameBackfillService : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IHostApplicationLifetime _lifetime;
    private readonly ILogger<UserTenantLoginNameBackfillService> _logger;
    private readonly bool _enabled;

    public UserTenantLoginNameBackfillService(
        IServiceScopeFactory scopeFactory,
        IHostApplicationLifetime lifetime,
        IConfiguration configuration,
        ILogger<UserTenantLoginNameBackfillService> logger)
    {
        _scopeFactory = scopeFactory;
        _lifetime = lifetime;
        _logger = logger;
        _enabled = configuration.GetValue("UserTenantLoginNameBackfill:Enabled", true);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_enabled)
            return;

        try
        {
            // Let the API finish starting and serve its first requests first.
            await WaitForStartAsync(stoppingToken);
            await Task.Delay(TimeSpan.FromSeconds(60), stoppingToken);
            await RunAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Copying usernames to catalog.UserTenants failed; sign-in by username may miss older users.");
        }
    }

    private Task WaitForStartAsync(CancellationToken stoppingToken)
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _lifetime.ApplicationStarted.Register(() => started.TrySetResult());
        stoppingToken.Register(() => started.TrySetCanceled(stoppingToken));
        return started.Task;
    }

    private async Task RunAsync(CancellationToken ct)
    {
        await using var scope = _scopeFactory.CreateAsyncScope();
        var catalogFactory = scope.ServiceProvider.GetRequiredService<IDbContextFactory<CatalogDbContext>>();
        var resolver = scope.ServiceProvider.GetRequiredService<ITenantConnectionStringResolver>();

        await using var catalog = await catalogFactory.CreateDbContextAsync(ct);
        var hasColumn = await catalog.Database
            .SqlQuery<int>($"""
                SELECT count(*)::int AS "Value" FROM information_schema.columns
                WHERE table_schema = 'catalog' AND table_name = 'UserTenants' AND column_name = 'LoginName'
                """)
            .SingleAsync(ct);
        if (hasColumn == 0)
        {
            _logger.LogInformation(
                "catalog.UserTenants has no LoginName column yet (run scripts/2026-12-07_catalog_usertenants_loginname.sql); sign-in by username is off.");
            return;
        }

        var tenantIds = await catalog.Tenants.AsNoTracking()
            .Where(t => t.IsActive)
            .Select(t => t.Id)
            .ToListAsync(ct);

        var copied = 0;
        var failed = 0;
        foreach (var tenantId in tenantIds)
        {
            try
            {
                var users = await ReadUsernamesAsync(resolver, tenantId, ct);
                foreach (var (userId, email, loginName) in users)
                {
                    await UserTenantLoginNames.SetAsync(catalog, tenantId, userId, email, loginName, ct);
                    copied++;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                failed++;
                _logger.LogWarning(ex, "Could not read usernames of tenant {TenantId}.", tenantId);
            }
        }

        _logger.LogInformation(
            "Usernames checked against catalog.UserTenants: {Users} user(s) in {Tenants} tenant(s), {Failed} tenant(s) skipped.",
            copied, tenantIds.Count, failed);
    }

    internal static async Task<List<(Guid UserId, string Email, string LoginName)>> ReadUsernamesAsync(
        ITenantConnectionStringResolver resolver,
        Guid tenantId,
        CancellationToken ct)
    {
        var result = new List<(Guid, string, string)>();
        var connectionString = await resolver.GetConnectionStringAsync(tenantId, ct);
        if (string.IsNullOrWhiteSpace(connectionString))
            return result;

        await using var connection = new NpgsqlConnection(TenantConnectionPool.WithoutPooling(connectionString));
        await connection.OpenAsync(ct);
        await using var command = new NpgsqlCommand(
            """
            SELECT "Id", "Email", "LoginName" FROM users."Users"
            WHERE "TenantId" = @tenantId AND NOT "IsDeleted" AND "LoginName" IS NOT NULL AND btrim("LoginName") <> ''
            """,
            connection);
        command.Parameters.AddWithValue("tenantId", tenantId);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
            result.Add((reader.GetGuid(0), reader.GetString(1), reader.GetString(2)));
        return result;
    }
}
