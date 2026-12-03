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
        // AgentBuilder__TenantIds may be one comma-separated line (an app setting); the binder does not split it, so read it the way the
        // engine's AgentBuilderFlag does. Otherwise these screens would treat the tenant list as "every tenant" while agent runs refuse.
        services.PostConfigure<AgentBuilderOptions>(o => o.TenantIds = AgentBuilderOptions.ReadTenantIds(o.TenantIds, configuration[$"{AgentBuilderOptions.SectionName}:TenantIds"]));
        services.AddHttpContextAccessor();
        services.AddScoped<IAgentBuilderSchemaEnsurer, AgentBuilderSchemaEnsurer>();
        services.AddScoped<IAgentBuilderAuthorizer, AgentBuilderAuthorizer>();
        services.AddHttpClient<IAgentBuilderClient, AgentBuilderClient>();
        services.AddScoped<IAgentWorkflowCopyArchiver, AgentWorkflowCopyArchiver>();
        services.AddScoped<IAgentBuilderRoleSplit, AgentBuilderRoleSplit>();
        return services;
    }
}
