using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Jobs;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.AgentBuilder;

/// <summary>
/// DI registration of package P2-B (engine: AGENT step, job, run client): the only shared file P2-B registers in.
/// Settings: <c>AgentBuilder:Engine:*</c> (poll interval/timeout, attempts, inline file budget), <c>AgentBuilder:Run:BaseUrl</c> (optional; default is
/// the origin of <c>Agents:ChatUrl</c>), <c>AiGateway:AdminKey</c> (the shared gateway key; <c>AgentBuilder:Run:GatewayKey</c> overrides), and the
/// per-tenant switch <c>AgentBuilder:Enabled</c> / <c>AgentBuilder:TenantIds</c>.
/// </summary>
public static class AgentEngineRegistration
{
    public static IServiceCollection AddAgentEngine(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<AgentEngineOptions>(configuration.GetSection(AgentEngineOptions.SectionName));
        services.Configure<AgentRunClientOptions>(options =>
        {
            configuration.GetSection("AgentBuilder:Run").Bind(options);
            if (string.IsNullOrWhiteSpace(options.GatewayKey))
                options.GatewayKey = configuration["AiGateway:AdminKey"];
        });

        // Each call has its own timeout inside the client (polling is a loop of short calls), so the HttpClient itself must not cut in.
        services.AddHttpClient<IAgentRunClient, AgentRunClient>(client => client.Timeout = Timeout.InfiniteTimeSpan);
        services.AddScoped<IAgentStepEnvironment, AgentStepEnvironment>();
        // A node with "apResult" on also saves its answer as the AP result row (the AP screens read it). Off per node by default.
        services.AddScoped<IAgentApResultWriter, AgentApResultWriter>();
        services.AddScoped<IAgentStepService, AgentStepService>();
        services.AddScoped<IAgentJobClient, AgentJobClient>();
        services.AddScoped<RunAgentJob>();
        return services;
    }
}
