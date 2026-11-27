using SaaSApp.SharedKernel.Audit;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// <see cref="IRequestVia"/> from the <c>Via</c> items <c>PlaygroundApiKeyMiddleware</c> puts on MCP calls
/// (<see cref="McpCallContext.ViaItem"/>, <see cref="McpCallContext.ClientItem"/>, <see cref="McpCallContext.KeyHintItem"/>).
/// </summary>
public sealed class HttpRequestVia : IRequestVia
{
    private readonly IHttpContextAccessor _http;

    public HttpRequestVia(IHttpContextAccessor http) => _http = http;

    public RequestVia? Current => From(_http.HttpContext);

    public static RequestVia? From(HttpContext? context)
    {
        if (context is null || !context.Items.TryGetValue(McpCallContext.ViaItem, out var via) || via is not string v || string.IsNullOrWhiteSpace(v))
            return null;
        return new RequestVia(v, Text(context, McpCallContext.ClientItem), Text(context, McpCallContext.KeyHintItem));
    }

    private static string? Text(HttpContext context, string key) =>
        context.Items.TryGetValue(key, out var value) && value is string s && !string.IsNullOrWhiteSpace(s) ? s : null;
}
