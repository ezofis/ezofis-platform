using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace SaaSApp.Workflow.Infrastructure.Jobs;

/// <summary>
/// Laptop only (<c>EmailIngest:LocalTestMode</c>): every 30 seconds, polls the mailboxes this API connected. They are stored
/// switched off in the shared nonprod database, so dev never reads them. Registered only when the setting is on.
/// </summary>
public sealed class LocalTestMailboxPoller : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(30);

    private readonly IServiceProvider _services;
    private readonly ILogger<LocalTestMailboxPoller> _logger;

    public LocalTestMailboxPoller(IServiceProvider services, ILogger<LocalTestMailboxPoller> logger)
    {
        _services = services;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogWarning(
            "EmailIngest:LocalTestMode is ON: mailboxes connected from this API are saved switched off (dev ignores them) and polled here every {Seconds}s.",
            Interval.TotalSeconds);
        using var timer = new PeriodicTimer(Interval);
        do
        {
            try
            {
                using var scope = _services.CreateScope();
                var job = ActivatorUtilities.CreateInstance<RunEmailIngestPollJob>(scope.ServiceProvider);
                await job.ExecuteLocalTest();
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                _logger.LogWarning(ex, "Local test mailbox poll failed.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
