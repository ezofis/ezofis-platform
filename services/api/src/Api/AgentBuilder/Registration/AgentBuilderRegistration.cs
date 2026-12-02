using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// The ONE call site of the Agent Builder (Phase 2) registrations: <c>Program.cs</c> calls <see cref="AddAgentBuilder"/> once. Each package
/// owns exactly one of the four extension methods it calls (files in this folder), so no later package edits Program.cs or this file.
/// Contract interfaces live in SaaSApp.Workflow.Application.Contracts (Agent*.cs, IAgent*.cs).
/// </summary>
public static class AgentBuilderRegistration
{
    public static IServiceCollection AddAgentBuilder(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddAgentEngine(configuration);         // P2-B
        services.AddAgentMapper(configuration);         // P2-C
        services.AddAgentBuilderAccess(configuration);  // P2-D
        services.AddAgentTicketSummary(configuration);  // P2-E
        services.AddAgentReleases();                    // releases from the EZOFIS tenant to clients
        return services;
    }
}
