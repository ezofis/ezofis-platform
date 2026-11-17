using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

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
        services.AddScoped<IAgentFormStore, AgentFormWriter>();
        services.AddScoped<IAgentNumberSeries, AgentNumberSeries>();
        services.AddScoped<SaaSApp.Api.Services.IAgentSeriesSetup, SaaSApp.Api.Services.AgentSeriesSetup>(); // Staff console: a bundle's number series in another customer's database
        services.AddScoped<IAgentOutputMapper, AgentOutputMapper>();
        services.AddScoped<IAgentMappingEditor, AgentMappingEditor>(); // P4-5: derive-form-schema and preview
        return services;
    }
}
