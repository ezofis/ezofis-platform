using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.ActivityLog.Application.Contracts;
using SaaSApp.ActivityLog.Infrastructure.Options;
using SaaSApp.ActivityLog.Infrastructure.Services;

namespace SaaSApp.ActivityLog.Infrastructure;

public static class ActivityLogInfrastructureServiceCollectionExtensions
{
    public static IServiceCollection AddActivityLogInfrastructure(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.Configure<ActivityLogOptions>(configuration.GetSection(ActivityLogOptions.SectionName));
        services.Configure<EventLogOptions>(configuration.GetSection(EventLogOptions.SectionName));
        services.AddSingleton<IActivityLogWriter, ActivityLogWriter>();
        services.AddScoped<ActivityLogInsertService>();
        // Event Log / Audit & Logs writes: requests queue them, one background service saves them in batches.
        services.AddSingleton<AuditWriteQueue>();
        services.AddSingleton<IEventLogWriter, EventLogWriter>();
        services.AddHostedService<AuditWriteService>();
        services.AddScoped<EventLogInsertService>();
        services.AddScoped<IActivityLogSchemaService, ActivityLogSchemaService>();
        services.AddScoped<IActivityLogQueryService, ActivityLogQueryService>();
        services.AddScoped<IEventLogQueryService, EventLogQueryService>();
        return services;
    }
}
