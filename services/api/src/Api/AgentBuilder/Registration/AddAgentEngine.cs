using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-B (engine: AGENT step, job, run client). EMPTY STUB created by P2-0: P2-B (engine: AGENT step, job, run client) puts its registrations in the body of this method and in no other shared
/// file. Typical: IAgentRunClient -> AgentRunClient, AgentStepService, AgentJobClient, the options for AiGateway/AgentBuilder.
/// </summary>
public static class AgentEngineRegistration
{
    public static IServiceCollection AddAgentEngine(this IServiceCollection services, IConfiguration configuration)
    {
        // P2-B (engine: AGENT step, job, run client): register here (and only here).
        return services;
    }
}
