using System.Text;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Api.Services;

/// <summary>What the agents answered. <c>NotConfigured</c> means this API has no key or the agents switched the routes off.</summary>
public sealed record AiGatewayReply(int Status, string Body, bool NotConfigured = false);

/// <summary>Calls the AI gateway's internal staff routes on the agents service. Staff-only: callers check the PlatformStaff policy first.</summary>
public interface IAiGatewayAdminClient
{
    Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken);

    /// <summary>Same call with a ready-made body (for example a multipart upload) and its own time limit in seconds (at most 300).</summary>
    Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken);
}

public sealed class AiGatewayAdminClient : IAiGatewayAdminClient
{
    public const string KeyHeader = "X-Gateway-Key";
    private const string Prefix = "/internal/gateway/";

    private readonly HttpClient _http;
    private readonly AiGatewayAdminOptions _options;
    private readonly AgentsChatOptions _agents;
    private readonly ILogger<AiGatewayAdminClient> _logger;

    public AiGatewayAdminClient(
        HttpClient http,
        IOptions<AiGatewayAdminOptions> options,
        IOptions<AgentsChatOptions> agents,
        ILogger<AiGatewayAdminClient> logger)
    {
        _http = http;
        _options = options.Value;
        _agents = agents.Value;
        _logger = logger;
    }

    /// <summary>The agents' base address, derived from <c>Agents:ChatUrl</c> (".../chat" is removed).</summary>
    public static string BaseUrl(string? chatUrl)
    {
        var url = (chatUrl ?? string.Empty).Trim().TrimEnd('/');
        if (url.EndsWith("/chat", StringComparison.OrdinalIgnoreCase))
            url = url[..^5].TrimEnd('/');
        return url;
    }

    public Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken) =>
        SendCoreAsync(method, pathAndQuery, jsonBody is null ? null : new StringContent(jsonBody, Encoding.UTF8, "application/json"),
            Math.Clamp(_options.TimeoutSeconds, 1, 60), cancellationToken);

    public Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken) =>
        SendCoreAsync(method, pathAndQuery, content, Math.Clamp(timeoutSeconds, 1, 300), cancellationToken);

    private async Task<AiGatewayReply> SendCoreAsync(HttpMethod method, string pathAndQuery, HttpContent? content, int timeoutSeconds, CancellationToken cancellationToken)
    {
        var baseUrl = BaseUrl(_agents.ResolveChatUrl());
        if (string.IsNullOrWhiteSpace(_options.AdminKey) || baseUrl.Length == 0)
            return new AiGatewayReply(503, string.Empty, NotConfigured: true);

        using var request = new HttpRequestMessage(method, baseUrl + Prefix + pathAndQuery.TrimStart('/'));
        request.Headers.Add(KeyHeader, _options.AdminKey);
        if (content is not null)
            request.Content = content;

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
        try
        {
            using var response = await _http.SendAsync(request, timeout.Token);
            var body = await response.Content.ReadAsStringAsync(timeout.Token);
            var status = (int)response.StatusCode;
            // 404: the agents have no GATEWAY_ADMIN_KEY (routes switched off). 401: the two keys differ.
            if (status == 404)
                return new AiGatewayReply(503, string.Empty, NotConfigured: true);
            if (status == 401)
            {
                _logger.LogWarning("AI gateway admin key was refused by the agents service; check AiGateway:AdminKey matches GATEWAY_ADMIN_KEY");
                return new AiGatewayReply(502, string.Empty);
            }
            return new AiGatewayReply(status, body);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or OperationCanceledException)
        {
            if (cancellationToken.IsCancellationRequested)
                throw;
            _logger.LogWarning("Could not reach the agents service for the AI gateway staff screen: {Error}", ex.GetType().Name);
            return new AiGatewayReply(502, string.Empty);
        }
    }
}
