using Hangfire;
using Hangfire.Server;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Jobs;

/// <summary>Arguments of a queued folder storage switch (kept small: Hangfire stores them as JSON).</summary>
public sealed record StorageSwitchJobArgs(Guid TenantId, Guid RepositoryId, Guid SwitchId, Guid? UserId);

/// <summary>
/// Hangfire: moves a folder's files to its new storage, or deletes the old files (see
/// <see cref="Services.RepositoryStorageSwitchService"/>). Progress is written to repository."StorageSwitches".
/// No automatic retry: files that fail are listed and the user retries by starting the move again. A job that a
/// server restart interrupts is picked up again by Hangfire and continues with the files not moved yet.
/// </summary>
public sealed class StorageSwitchJob
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ITenantConnectionStringResolver _connectionStringResolver;
    private readonly ILogger<StorageSwitchJob> _logger;

    public StorageSwitchJob(
        IServiceScopeFactory scopeFactory,
        ITenantConnectionStringResolver connectionStringResolver,
        ILogger<StorageSwitchJob> logger)
    {
        _scopeFactory = scopeFactory;
        _connectionStringResolver = connectionStringResolver;
        _logger = logger;
    }

    [DisableConcurrentExecution(timeoutInSeconds: 60)]
    [AutomaticRetry(Attempts = 0)]
    [JobDisplayName("Folder storage switch · {0}")]
    public async Task Execute(string tenantDisplay, StorageSwitchJobArgs args, PerformContext? context)
    {
        context?.SetJobParameter("TenantId", args.TenantId.ToString("D"));
        context?.SetJobParameter("TenantName", tenantDisplay);
        _logger.LogInformation(
            "Storage switch job {JobId} started: tenant {TenantDisplay}, repository {RepositoryId}, switch {SwitchId}",
            context?.BackgroundJob.Id, tenantDisplay, args.RepositoryId, args.SwitchId);

        var connectionString = await _connectionStringResolver.GetConnectionStringAsync(args.TenantId);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException($"Tenant connection string not found for {args.TenantId:D}.");

        using var scope = _scopeFactory.CreateScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
        var jobContext = services.GetRequiredService<JobExecutionContext>();
        jobContext.Set(args.TenantId, args.UserId ?? Guid.Empty);
        try
        {
            await services.GetRequiredService<IRepositoryStorageSwitchService>()
                .RunAsync(args.SwitchId, args.TenantId, args.UserId, CancellationToken.None);
        }
        finally
        {
            jobContext.Clear();
        }
    }
}
