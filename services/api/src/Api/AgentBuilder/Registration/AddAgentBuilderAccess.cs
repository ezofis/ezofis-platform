using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-D (roles, agent API, flag). EMPTY STUB created by P2-0: P2-D (roles, agent API, flag) puts its registrations in the body of this method and in no other shared
/// file. Typical: IAgentBuilderAuthorizer, AgentBuilderClient, the AgentBuilder options (Enabled, TenantIds, RouteActions).
/// </summary>
public static class AgentBuilderAccessRegistration
{
    public static IServiceCollection AddAgentBuilderAccess(this IServiceCollection services, IConfiguration configuration)
    {
        // P2-D (roles, agent API, flag): register here (and only here).
        return services;
    }
}
