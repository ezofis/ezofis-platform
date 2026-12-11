using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Runs imports and syncs of data tables apart from the request that asked for them, so a long one
/// goes on after the caller has its answer. A few at a time, to spare the database.
/// </summary>
public sealed class DataTableJobRunner
{
    private const int AtOnce = 3;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<DataTableJobRunner> _logger;

    public DataTableJobRunner(IServiceScopeFactory scopes, ILogger<DataTableJobRunner> logger)
    {
        _scopes = scopes;
        _logger = logger;
    }

    internal SemaphoreSlim Slots { get; } = new(AtOnce);

    internal Task Start(Guid tenantId, string connectionString, Guid userId, Func<DataTableService, Task> work)
    {
        // The request's context (its HttpContext) must not be seen by work that outlives it.
        using (ExecutionContext.SuppressFlow())
        {
            return Task.Run(async () =>
            {
                try
                {
                    await using var scope = _scopes.CreateAsyncScope();
                    var services = scope.ServiceProvider;
                    services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
                    services.GetRequiredService<JobExecutionContext>().Set(tenantId, userId);
                    await work((DataTableService)services.GetRequiredService<IDataTableService>());
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Data table job failed in tenant {TenantId}.", tenantId);
                    throw;
                }
            });
        }
    }
}
