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
        // Scoped: it uses the scoped tenant connection resolver. Its cache and version map are shared anyway.
        services.AddScoped<IMcpAccessService, McpAccessService>();
        services.AddScoped<McpKeyRules>();
        services.AddScoped<McpSettingsService>();
        // Audit writers (document timeline, request history) say "via MCP (client, key hint)" (N-06).
        services.AddHttpContextAccessor();
        services.AddSingleton<SaaSApp.SharedKernel.Audit.IRequestVia, HttpRequestVia>();
        return services;
    }
}
