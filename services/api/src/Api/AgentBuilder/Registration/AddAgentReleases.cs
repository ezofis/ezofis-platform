using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>DI registration of agent releases (an agent built in the EZOFIS tenant, copied into client tenants).</summary>
public static class AgentReleasesRegistration
{
    public static IServiceCollection AddAgentReleases(this IServiceCollection services)
    {
        // Factories (not types): the catalog database and the gateway client are registered by Program.cs, outside Agent Builder.
        services.AddScoped<IAgentReleaseTenants>(sp => new CatalogAgentReleaseTenants(
            sp.GetRequiredService<Microsoft.EntityFrameworkCore.IDbContextFactory<SaaSApp.Catalog.Persistence.CatalogDbContext>>()));
        services.AddScoped<IAgentReleaseService>(sp => new AgentReleaseService(
            sp.GetRequiredService<SaaSApp.Api.Services.IAiGatewayAdminClient>(),
            sp.GetRequiredService<IAgentReleaseTenants>(),
            sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<AgentBuilderOptions>>(),
            sp.GetRequiredService<Microsoft.Extensions.Logging.ILogger<AgentReleaseService>>()));
        return services;
    }
}
