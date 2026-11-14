using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-E (ticket summary projection). EMPTY STUB created by P2-0: P2-E (ticket summary projection) puts its registrations in the body of this method and in no other shared
/// file. Typical: AgentTicketSummaryStore as IAgentTicketSummaryWriter and IAgentTicketSummaryReader.
/// </summary>
public static class AgentTicketSummaryRegistration
{
    public static IServiceCollection AddAgentTicketSummary(this IServiceCollection services, IConfiguration configuration)
    {
        // P2-E (ticket summary projection): register here (and only here).
        return services;
    }
}
