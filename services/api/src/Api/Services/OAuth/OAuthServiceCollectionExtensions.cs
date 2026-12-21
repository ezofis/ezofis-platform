using Microsoft.Extensions.Options;

namespace SaaSApp.Api.Services.OAuth;

public static class OAuthServiceCollectionExtensions
{
    /// <summary>OAuth browser sign-in for MCP. Registered always; does nothing unless <c>Mcp:OAuth:Enabled</c> is true.</summary>
    public static IServiceCollection AddMcpOAuth(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<OAuthOptions>(configuration.GetSection(OAuthOptions.SectionName));
        services.AddSingleton<OAuthRevocations>();
        services.AddSingleton<OAuthRegistrationLimiter>();
        services.AddSingleton<IOAuthStore>(_ => new PostgresOAuthStore(
            configuration.GetConnectionString("CatalogConnection")
            ?? configuration.GetConnectionString("DefaultConnection")
            ?? throw new InvalidOperationException("Catalog connection string is not configured.")));
        services.AddScoped<IOAuthPeople, OAuthPeople>();
        services.AddScoped<IOAuthEnvironments, OAuthEnvironments>();
        services.AddScoped(sp => new OAuthService(
            sp.GetRequiredService<IOAuthStore>(),
            sp.GetRequiredService<IOAuthPeople>(),
            sp.GetRequiredService<OAuthRevocations>(),
            sp.GetRequiredService<IOptionsMonitor<OAuthOptions>>(),
            sp.GetRequiredService<IOptionsMonitor<Mcp.McpOptions>>(),
            sp.GetRequiredService<ILogger<OAuthService>>()));
        services.AddScoped<IOAuthTokenGate, OAuthTokenGate>();
        return services;
    }
}

/// <summary>Limits client registration, which needs no sign-in. Counted per API instance, per hour.</summary>
public sealed class OAuthRegistrationLimiter
{
    private readonly IOptionsMonitor<OAuthOptions> _options;
    private readonly Dictionary<string, int> _counts = new(StringComparer.Ordinal);
    private readonly object _gate = new();
    private long _hour;
    private int _total;

    public OAuthRegistrationLimiter(IOptionsMonitor<OAuthOptions> options) => _options = options;

    public bool TryAcquire(string source)
    {
        lock (_gate)
        {
            var hour = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 3600;
            if (hour != _hour)
            {
                _hour = hour;
                _total = 0;
                _counts.Clear();
            }

            var mine = _counts.GetValueOrDefault(source);
            if (_total >= _options.CurrentValue.RegistrationsPerHour || mine >= _options.CurrentValue.RegistrationsPerHourPerSource)
                return false;
            _counts[source] = mine + 1;
            _total++;
            return true;
        }
    }
}
