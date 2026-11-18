using Microsoft.Extensions.DependencyInjection;

namespace SaaSApp.Playground.Infrastructure;

public static class PlaygroundInfrastructureServiceCollectionExtensions
{
    /// <summary>API Playground key storage and usage logging.</summary>
    public static IServiceCollection AddPlaygroundInfrastructure(this IServiceCollection services)
    {
        services.AddScoped<IPlaygroundApiKeyService, PlaygroundApiKeyService>();
        return services;
    }
}
