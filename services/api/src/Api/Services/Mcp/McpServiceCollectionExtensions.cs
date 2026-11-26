namespace SaaSApp.Api.Services.Mcp;

public static class McpServiceCollectionExtensions
{
    /// <summary>MCP key rules (attestation, access, route catalogue, limits) and the MCP settings service.</summary>
    public static IServiceCollection AddMcpAccess(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<McpOptions>(configuration.GetSection(McpOptions.SectionName));
        services.AddSingleton(_ => McpRouteCatalog.LoadEmbedded());
        services.AddSingleton<McpRateLimiter>();
        services.AddSingleton(sp => new McpAttestation(sp.GetRequiredService<Microsoft.Extensions.Options.IOptionsMonitor<McpOptions>>()));
        services.AddSingleton<IMcpAccessService, McpAccessService>();
        services.AddScoped<McpKeyRules>();
        services.AddScoped<McpSettingsService>();
        return services;
    }
}
