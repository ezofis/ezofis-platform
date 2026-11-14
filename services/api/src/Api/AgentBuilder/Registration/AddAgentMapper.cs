using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-C (output mapper, number series). EMPTY STUB created by P2-0: P2-C (output mapper, number series) puts its registrations in the body of this method and in no other shared
/// file. Typical: IAgentOutputMapper, IAgentNumberSeries.
/// </summary>
public static class AgentMapperRegistration
{
    public static IServiceCollection AddAgentMapper(this IServiceCollection services, IConfiguration configuration)
    {
        // P2-C (output mapper, number series): register here (and only here).
        return services;
    }
}
