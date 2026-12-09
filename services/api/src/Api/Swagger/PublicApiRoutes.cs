using SaaSApp.Api.Services.Mcp;

namespace SaaSApp.Api.Swagger;

/// <summary>
/// The public API beyond the <see cref="PublicApiAttribute"/> endpoints: every route of the MCP route catalogue
/// (contracts/mcp/toolsets/*.yaml, reviewed for outside callers) in the toolsets below. Its title and description name
/// the endpoint in the API Playground, and its toolset groups it (Workflows, Folders, Forms, Integrations…).
/// The admin and account toolsets are never public: organization settings and personal keys stay in the app.
/// A read-only key may call a route whose safety is <c>read</c>, even a POST (a search).
/// </summary>
public static class PublicApiRoutes
{
    public const string GroupExtension = "x-ezofis-group";

    /// <summary>Public toolsets, in the order the Playground shows them.</summary>
    public static readonly IReadOnlyList<string> Toolsets =
    [
        "requests", "workflow_design", "documents", "forms", "connectors", "reports", "sign", "portals", "agents"
    ];

    private static readonly Lazy<McpRouteCatalog> Catalog = new(McpRouteCatalog.LoadEmbedded);

    /// <summary>The public catalogue route for a method and route template, or null.</summary>
    public static McpRoute? Find(string? method, string? template)
    {
        if (string.IsNullOrEmpty(method) || string.IsNullOrEmpty(template))
            return null;
        var route = Catalog.Value.Find(method, template);
        return route is not null && Toolsets.Contains(route.Toolset) ? route : null;
    }

    /// <summary>The public catalogue route of a matched endpoint, or null.</summary>
    public static McpRoute? Find(string? method, Endpoint? endpoint) =>
        Find(method, (endpoint as RouteEndpoint)?.RoutePattern.RawText);

    /// <summary>True when a read-only key may call it: the catalogue says it only reads.</summary>
    public static bool ReadsOnly(string? method, Endpoint? endpoint) =>
        string.Equals(Find(method, endpoint)?.Safety, McpSafety.Read, StringComparison.OrdinalIgnoreCase);
}
