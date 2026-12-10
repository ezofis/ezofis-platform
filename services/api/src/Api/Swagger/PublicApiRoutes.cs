using SaaSApp.Api.Services.Mcp;

namespace SaaSApp.Api.Swagger;

/// <summary>
/// The public API beyond the <see cref="PublicApiAttribute"/> endpoints: the MCP route catalogue's public routes
/// (contracts/mcp/toolsets/*.yaml, already reviewed for outside callers). Every route of a customer area (Workflows,
/// Workflow builder, Folders, Forms, Integrations, Reports, E-sign, Portals, AI agents) is public unless its entry says
/// <c>public: false</c>, so a new MCP tool or agent function shows up in the API Playground without a change here. Their
/// title and description name the endpoint, and their toolset groups it. Admin, account and app-only calls stay private.
/// A read-only key may call a route whose safety is <c>read</c>, even a POST (a search).
/// </summary>
public static class PublicApiRoutes
{
    public const string GroupExtension = "x-ezofis-group";

    private static readonly Lazy<McpRouteCatalog> Catalog = new(McpRouteCatalog.LoadEmbedded);

    /// <summary>The public catalogue route for a method and route template, or null.</summary>
    public static McpRoute? Find(string? method, string? template)
    {
        if (string.IsNullOrEmpty(method) || string.IsNullOrEmpty(template))
            return null;
        var route = Catalog.Value.Find(method, template);
        return route is { Public: true } ? route : null;
    }

    /// <summary>The public catalogue route of a matched endpoint, or null.</summary>
    public static McpRoute? Find(string? method, Endpoint? endpoint) =>
        Find(method, (endpoint as RouteEndpoint)?.RoutePattern.RawText);

    /// <summary>True when a read-only key may call it: the catalogue says it only reads.</summary>
    public static bool ReadsOnly(string? method, Endpoint? endpoint) =>
        string.Equals(Find(method, endpoint)?.Safety, McpSafety.Read, StringComparison.OrdinalIgnoreCase);
}
