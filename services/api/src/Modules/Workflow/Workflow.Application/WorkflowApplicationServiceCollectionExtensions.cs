using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Design;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Workflow.Application;

public static class WorkflowApplicationServiceCollectionExtensions
{
    public static IServiceCollection AddWorkflowApplication(this IServiceCollection services)
    {
        services.AddMediatR(config => config.RegisterServicesFromAssembly(typeof(WorkflowApplicationServiceCollectionExtensions).Assembly));
        // Agents module A2 (contracts/agent-builder/use-api.md): saves Use-it workflows through the editor's own commands.
        services.AddScoped<IAgentUseWorkflowStore, AgentUseWorkflowStore>();
        // Step-level design (contracts/workflows/design-api.md). IWorkflowDesignDirectory is registered in Infrastructure.
        services.AddScoped<IWorkflowDesignService, WorkflowDesignService>();
        // Note: ITenantContext is registered in Infrastructure layer (WorkflowTenantContext)
        // because it needs access to ITenantConnectionProvider
        return services;
    }
}
