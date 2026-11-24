using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-D (roles, agent API, flag): options (Enabled, TenantIds, RouteActions), the authorizer built on
/// role data, and the agents client. Nothing else registers these.
/// </summary>
public static class AgentBuilderAccessRegistration
{
    public static IServiceCollection AddAgentBuilderAccess(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<AgentBuilderOptions>(configuration.GetSection(AgentBuilderOptions.SectionName));
        services.AddHttpContextAccessor();
        services.AddScoped<IAgentBuilderSchemaEnsurer, AgentBuilderSchemaEnsurer>();
        services.AddScoped<IAgentBuilderAuthorizer, AgentBuilderAuthorizer>();
        services.AddHttpClient<IAgentBuilderClient, AgentBuilderClient>();
        services.AddScoped<IAgentWorkflowCopyArchiver, AgentWorkflowCopyArchiver>();
        services.AddScoped<IAgentBuilderRoleSplit, AgentBuilderRoleSplit>();
        return services;
    }
}
