using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace SaaSApp.MultiTenancy;

public static class MultiTenancyServiceCollectionExtensions
{
public static IServiceCollection AddMultiTenancy(this IServiceCollection services)
{
    services.AddHttpContextAccessor();
    services.AddScoped<JobExecutionContext>();
    services.AddScoped<HttpTenantProvider>();
    services.AddScoped<ITenantProvider, AmbientTenantProvider>();
    services.AddScoped<ITenantConnectionProvider, TenantConnectionProvider>();
    // The API replaces this with the trial lock (SandboxTenantLockCheck).
    services.TryAddScoped<ITenantLockCheck, NoTenantLockCheck>();
    return services;
}
}
