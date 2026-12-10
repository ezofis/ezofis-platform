using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Routing;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// One route an MCP key may call (an entry of <c>contracts/mcp/generated/routes.json</c>): method, route template (OpenAPI
/// spelling), safety class, toolset, the tools that call it, and whether it is a job status route (<c>poll</c>, counted as a
/// tenth for the rate limit; optional).
/// </summary>
public sealed record McpRoute
{
    public McpRoute() { }

    public McpRoute(string method, string route, string tool, string toolset, string safety, bool poll = false)
    {
        Method = method;
        Route = route;
        Tools = [tool];
        Toolset = toolset;
        Safety = safety;
        Poll = poll;
    }

    [JsonPropertyName("method")] public string Method { get; init; } = "";
    [JsonPropertyName("route")] public string Route { get; init; } = "";
    [JsonPropertyName("safety")] public string Safety { get; init; } = "";
    [JsonPropertyName("toolset")] public string Toolset { get; init; } = "";
    [JsonPropertyName("tools")] public IReadOnlyList<string> Tools { get; init; } = [];
    [JsonPropertyName("poll")] public bool Poll { get; init; }

    /// <summary>The tool's title, e.g. "List forms". Also names the route in the public API reference.</summary>
    [JsonPropertyName("title")] public string? Title { get; init; }

    [JsonPropertyName("description")] public string? Description { get; init; }

    /// <summary>
    /// True when the route is part of the public REST API (API Playground Console and reference). The manifest generator
    /// sets it for every route of a customer area unless its toolset file says <c>public: false</c>.
    /// </summary>
    [JsonPropertyName("public")] public bool Public { get; init; }

    /// <summary>
    /// <c>required</c> when the manifest marks the route <c>idempotency: required</c>: a write sent with an
    /// <c>Idempotency-Key</c> header is answered once and replayed for a retry (<c>IdempotencyMiddleware</c>, N-04).
    /// </summary>
    [JsonPropertyName("idempotency")] public string? Idempotency { get; init; }

    [JsonIgnore] public bool IdempotencyRequired => string.Equals(Idempotency, "required", StringComparison.OrdinalIgnoreCase);

    /// <summary>The first tool that calls this route (for logs).</summary>
    [JsonIgnore] public string Tool => Tools.Count > 0 ? Tools[0] : "";
}

/// <summary>
/// The MCP route catalogue: the allow-list for MCP keys (design 4.2 step 5). Loaded from the embedded <c>routes.json</c>
/// (generated from the reviewed manifest, <c>contracts/mcp/generated/routes.json</c>; until the generator lands it is a
/// hand-written fixture in <c>Services/Mcp/routes.json</c>), plus the MCP server's own routes (<c>/api/mcp/session</c>,
/// <c>/api/mcp/me/toolsets</c>). A route is matched by HTTP method and route template; templates are compared without
/// constraints and case-insensitively, so <c>api/notifications/{id:guid}</c> matches <c>/api/notifications/{id}</c>.
/// </summary>
public sealed partial class McpRouteCatalog
{
    public const string ResourceName = "mcp-routes.json";

    /// <summary>
    /// The MCP server's own routes and the file routes. Toolset <see cref="McpToolsets.Core"/>, never off; read keys may use
    /// the ones whose safety is read.
    /// </summary>
    public static readonly IReadOnlyList<McpRoute> CoreRoutes =
    [
        new("GET", "/api/mcp/session", "ezofis_session", McpToolsets.Core, McpSafety.Read),
        new("GET", "/api/mcp/me/toolsets", "ezofis_toolsets", McpToolsets.Core, McpSafety.Read),
        // Choosing which toolsets are listed changes only the person's own MCP view, so read keys may do it too.
        new("PUT", "/api/mcp/me/toolsets", "ezofis_toolsets", McpToolsets.Core, McpSafety.Read),
        // Upload sessions and download links (design 7.4, 9.4): the file tools serve every toolset that moves files
        // (documents, requests, forms, connectors, sign, agents), so they belong to none and an organization's toolset choice
        // does not switch them off. The target's own checks apply when an upload is finished.
        new("POST", "/api/files/uploads", "file_upload_start", McpToolsets.Core, McpSafety.Draft),
        new("GET", "/api/files/uploads/{id}", "file_upload_status", McpToolsets.Core, McpSafety.Read, poll: true),
        new("POST", "/api/files/uploads/{id}/finish", "file_upload_finish", McpToolsets.Core, McpSafety.LiveIf),
        new("DELETE", "/api/files/uploads/{id}", "file_upload_cancel", McpToolsets.Core, McpSafety.Draft),
        new("POST", "/api/files/download-links", "file_download_link", McpToolsets.Core, McpSafety.Read)
    ];

    private readonly Dictionary<string, McpRoute> _routes;

    public McpRouteCatalog(IEnumerable<McpRoute> routes)
    {
        _routes = new Dictionary<string, McpRoute>(StringComparer.OrdinalIgnoreCase);
        foreach (var route in routes.Concat(CoreRoutes))
        {
            if (!McpSafety.All.Contains(route.Safety))
                throw new InvalidOperationException($"MCP route catalogue: unknown safety '{route.Safety}' for {route.Method} {route.Route}.");
            if (route.Toolset != McpToolsets.Core && !McpToolsets.IsKnown(route.Toolset))
                throw new InvalidOperationException($"MCP route catalogue: unknown toolset '{route.Toolset}' for {route.Method} {route.Route}.");
            _routes[Key(route.Method, route.Route)] = route;
        }
    }

    public IReadOnlyCollection<McpRoute> Routes => _routes.Values;

    /// <summary>The catalogue embedded in the API.</summary>
    public static McpRouteCatalog LoadEmbedded()
    {
        using var stream = typeof(McpRouteCatalog).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"MCP route catalogue not embedded: {ResourceName}");
        return Parse(stream);
    }

    public static McpRouteCatalog Parse(Stream json)
    {
        var file = JsonSerializer.Deserialize<RoutesFile>(json)
            ?? throw new InvalidOperationException("MCP route catalogue is empty.");
        if (file.Version != 1)
            throw new InvalidOperationException($"MCP route catalogue version {file.Version} is not supported (expected 1).");
        return new McpRouteCatalog(file.Routes ?? []);
    }

    /// <summary>The catalogue entry for a method and route template, or null when MCP keys may not call it.</summary>
    public McpRoute? Find(string method, string? template) =>
        template is null ? null : _routes.GetValueOrDefault(Key(method, template));

    /// <summary>The catalogue entry for a matched endpoint (its route pattern), or null.</summary>
    public McpRoute? Find(string method, Endpoint? endpoint) =>
        Find(method, (endpoint as RouteEndpoint)?.RoutePattern.RawText);

    /// <summary>
    /// <c>api/x/{id:guid}/{**rest}</c> and <c>/api/x/{id}/{rest}</c> both become <c>/api/x/{id}/{rest}</c>: a leading slash,
    /// no constraints, defaults, optional or catch-all markers, no trailing slash, lower case.
    /// </summary>
    public static string NormalizeTemplate(string template)
    {
        var t = ParameterPattern().Replace(template.Trim(), m => "{" + m.Groups["name"].Value + "}");
        t = "/" + t.Trim('/');
        return t.ToLowerInvariant();
    }

    internal static string Key(string method, string template) =>
        method.Trim().ToUpperInvariant() + " " + NormalizeTemplate(template);

    [GeneratedRegex(@"\{\**(?<name>[A-Za-z0-9_]+)[^}]*\}")]
    private static partial Regex ParameterPattern();

    private sealed class RoutesFile
    {
        [JsonPropertyName("version")] public int Version { get; set; }
        [JsonPropertyName("routes")] public List<McpRoute>? Routes { get; set; }
    }
}
