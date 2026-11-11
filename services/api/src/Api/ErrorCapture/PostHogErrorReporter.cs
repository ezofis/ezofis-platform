using System.Net.Http.Json;
using System.Threading.Channels;
using Microsoft.Extensions.Options;

namespace SaaSApp.Api.ErrorCapture;

/// <summary>
/// Queues error events and posts them to PostHog from a background loop, so a slow or down PostHog never slows or breaks a request.
/// The queue is small and drops the oldest event when full.
/// </summary>
public sealed class PostHogErrorReporter : BackgroundService, IErrorReporter
{
    public const string HttpClientName = "posthog-errors";

    private readonly Channel<IReadOnlyDictionary<string, object?>> _queue = Channel.CreateBounded<IReadOnlyDictionary<string, object?>>(
        new BoundedChannelOptions(100) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true });

    private readonly IHttpClientFactory _http;
    private readonly ErrorCaptureOptions _options;
    private readonly ILogger<PostHogErrorReporter> _logger;

    public PostHogErrorReporter(IHttpClientFactory http, IOptions<ErrorCaptureOptions> options, ILogger<PostHogErrorReporter> logger)
    {
        _http = http;
        _options = options.Value;
        _logger = logger;
    }

    public bool Enabled => _options.Enabled;

    public void Report(IReadOnlyDictionary<string, object?> properties)
    {
        if (Enabled)
        {
            _queue.Writer.TryWrite(properties);
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!Enabled)
        {
            return;
        }

        var client = _http.CreateClient(HttpClientName);
        client.Timeout = TimeSpan.FromSeconds(5);
        var url = _options.Host.TrimEnd('/') + "/capture/";

        await foreach (var properties in _queue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                var body = new Dictionary<string, object?>
                {
                    ["api_key"] = _options.Key,
                    ["event"] = "$exception",
                    ["distinct_id"] = "ezofis-api",
                    ["properties"] = properties,
                    ["timestamp"] = DateTime.UtcNow.ToString("o"),
                };
                using var response = await client.PostAsJsonAsync(url, body, stoppingToken);
                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("PostHog error capture got HTTP {Status}", (int)response.StatusCode);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                // Losing an error report is acceptable; breaking the API is not. Log the type only.
                _logger.LogWarning("PostHog error capture failed ({ExceptionType})", ex.GetType().Name);
            }
        }
    }
}
