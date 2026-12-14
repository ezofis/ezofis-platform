using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>
/// Tenants created before Audit &amp; Logs have no log database. Once after each start this gives every active tenant
/// that has none its log database (App and Sandbox share one), one at a time. Does nothing while
/// <c>AuditLogDatabase:Enabled</c> or <c>AuditLogDatabase:BackfillOnStart</c> is off. Safe on several API instances:
/// the provisioner locks each App/Sandbox pair and re-reads it.
/// </summary>
public sealed class AuditLogDatabaseBackfillService(
    IServiceScopeFactory scopeFactory,
    IHostApplicationLifetime lifetime,
    IOptions<AuditLogDatabaseOptions> options,
    ILogger<AuditLogDatabaseBackfillService> logger) : BackgroundService
{
    /// <summary>Stop after this many failures in a row (e.g. the roles script has not run on the server).</summary>
    private const int MaxFailuresInARow = 5;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Value.Enabled || !options.Value.BackfillOnStart)
            return;

        try
        {
            var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            lifetime.ApplicationStarted.Register(() => started.TrySetResult());
            stoppingToken.Register(() => started.TrySetCanceled(stoppingToken));
            await started.Task;
            // Let the API serve its first requests first.
            await Task.Delay(TimeSpan.FromSeconds(90), stoppingToken);
            await RunAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Creating log databases for existing tenants failed.");
        }
    }

    private async Task RunAsync(CancellationToken ct)
    {
        using var scope = scopeFactory.CreateScope();
        var factory = scope.ServiceProvider.GetRequiredService<IDbContextFactory<CatalogDbContext>>();
        var provisioner = scope.ServiceProvider.GetRequiredService<IAuditLogDatabaseProvisioner>();

        var pending = new List<(Guid Id, Guid? Paired)>();
        await using (var db = await factory.CreateDbContextAsync(ct))
        await using (var conn = new NpgsqlConnection(db.Database.GetConnectionString()))
        {
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand(
                """
                SELECT "Id", "PairedTenantId" FROM catalog."Tenants"
                WHERE "IsActive" AND "LogDatabaseName" IS NULL
                ORDER BY "CreatedAtUtc"
                """, conn);
            try
            {
                await using var reader = await cmd.ExecuteReaderAsync(ct);
                while (await reader.ReadAsync(ct))
                    pending.Add((reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetGuid(1)));
            }
            catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
            {
                logger.LogWarning("catalog.Tenants has no LogDatabaseName column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
                return;
            }
        }

        if (pending.Count == 0)
            return;
        logger.LogInformation("Creating log databases: {Count} tenant(s) have none.", pending.Count);

        int done = 0, failedInARow = 0;
        foreach (var (id, paired) in pending)
        {
            try
            {
                // A sandbox handled with its App earlier in this loop is skipped by the provisioner itself.
                await provisioner.EnsureForTenantAsync(id, paired, ct);
                done++;
                failedInARow = 0;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "Log database for tenant {TenantId} was not created.", id);
                if (++failedInARow >= MaxFailuresInARow)
                {
                    logger.LogWarning("Stopped creating log databases after {Count} failures in a row; {Done} done.", failedInARow, done);
                    return;
                }
            }
        }
        logger.LogInformation("Log databases checked for {Done} of {Count} tenant(s).", done, pending.Count);
    }
}
