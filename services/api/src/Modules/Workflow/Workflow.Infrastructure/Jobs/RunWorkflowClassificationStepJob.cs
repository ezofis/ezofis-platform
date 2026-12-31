using Hangfire;
using Hangfire.Server;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>Hangfire entry of a Classification step run (same shape as <see cref="RunWorkflowPromptAgentStepJob"/>): no Hangfire retry, tenant connection, progress rows.</summary>
public sealed class RunWorkflowClassificationStepJob
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ITenantConnectionStringResolver _connectionStringResolver;
    private readonly ILogger<RunWorkflowClassificationStepJob> _logger;

    public RunWorkflowClassificationStepJob(
        IServiceScopeFactory scopeFactory,
        ITenantConnectionStringResolver connectionStringResolver,
        ILogger<RunWorkflowClassificationStepJob> logger)
    {
        _scopeFactory = scopeFactory;
        _connectionStringResolver = connectionStringResolver;
        _logger = logger;
    }

    [AutomaticRetry(Attempts = 0)]
    [JobDisplayName("Classification · {0}")]
    public async Task Execute(string tenantDisplay, WorkflowClassificationStepJobArgs args, PerformContext? context)
    {
        // Trial ended (locked): the tenant is view only, so the step does not run (and is not retried).
        if (await _scopeFactory.SkipIfTenantLockedAsync(args.TenantId, _logger, "Classification step job"))
            return;

        var jobId = context?.BackgroundJob.Id
            ?? throw new InvalidOperationException("Hangfire PerformContext is required for Classification step jobs.");

        _logger.LogInformation(
            "Classification step job {JobId} started for workflow {WorkflowId} instance {InstanceId} activity {ActivityId}",
            jobId, args.WorkflowId, args.InstanceId, args.ActivityId);

        var connectionString = await _connectionStringResolver.GetConnectionStringAsync(args.TenantId);
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException($"Tenant connection string not found for {args.TenantId:D}.");

        using var scope = _scopeFactory.CreateScope();
        var services = scope.ServiceProvider;
        services.GetRequiredService<ITenantConnectionProvider>().SetConnectionString(connectionString);
        services.GetRequiredService<JobExecutionContext>().Set(args.TenantId, args.UserId);
        var progress = services.GetRequiredService<IApAgentJobProgressService>();

        var label = WorkflowClassificationStep.StatusLabel;
        try
        {
            await progress.SetHangfireStateAsync(jobId, "Processing", $"{label} started", cancellationToken: default);
            await progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("PROCESSING", $"{label} started"), default);

            await services.GetRequiredService<IWorkflowClassificationStepService>().ExecuteAsync(args, jobId);

            await progress.SetHangfireStateAsync(jobId, "Succeeded", $"{label} completed", cancellationToken: default);
            await progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("COMPLETED", $"{label} completed", 100), default);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Classification step job {JobId} failed for instance {InstanceId} activity {ActivityId}", jobId, args.InstanceId, args.ActivityId);
            try
            {
                await progress.SetHangfireStateAsync(jobId, "Failed", $"{label} failed", ex.Message);
                await progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("FAILED", $"{label} failed"), default);
            }
            catch (Exception progressEx)
            {
                _logger.LogWarning(progressEx, "Failed to persist Classification step job failure for {JobId}", jobId);
            }

            throw;
        }
        finally
        {
            services.GetRequiredService<JobExecutionContext>().Clear();
        }
    }
}
