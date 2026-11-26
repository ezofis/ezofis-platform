using System.Reflection;
using System.Text;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Middleware;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The MCP route catalogue (allow-list for MCP keys): it loads, every route in it exists in the API, and it never lists a
/// staff-only, anonymous or MCP-admin route. Also checks that the MCP admin routes are blocked for every key.
/// </summary>
public class McpRouteCatalogTests
{
    private static readonly McpRouteCatalog Catalog = McpRouteCatalog.LoadEmbedded();

    [Fact]
    public void The_embedded_catalogue_loads_with_the_core_routes()
    {
        Assert.NotEmpty(Catalog.Routes);
        Assert.NotNull(Catalog.Find("GET", "/api/mcp/session"));
        Assert.NotNull(Catalog.Find("PUT", "api/mcp/me/toolsets"));
        Assert.Null(Catalog.Find("DELETE", "/api/mcp/me/toolsets"));
    }

    [Theory]
    [InlineData("api/notifications/{id:guid}/read", "/api/notifications/{id}/read")]
    [InlineData("/API/Data/{**rest}", "/api/data/{rest}")]
    [InlineData("api/x/{id?}/", "/api/x/{id}")]
    [InlineData("api/x/{page:int=1}", "/api/x/{page}")]
    public void Templates_are_compared_without_constraints_or_case(string template, string normalized)
    {
        Assert.Equal(normalized, McpRouteCatalog.NormalizeTemplate(template));
    }

    [Fact]
    public void Every_catalogue_route_exists_and_is_never_staff_only_or_anonymous()
    {
        var actions = Actions();
        foreach (var route in Catalog.Routes)
        {
            var key = route.Method + " " + McpRouteCatalog.NormalizeTemplate(route.Route);
            Assert.True(actions.TryGetValue(key, out var action), $"{key} is in the MCP catalogue but not in the API.");
            Assert.False(action!.Anonymous, $"{key} allows anonymous calls; it can't be an MCP route.");
            Assert.False(action.StaffOnly, $"{key} is for EZOFIS staff only; it can't be an MCP route.");
        }
    }

    [Fact]
    public void The_mcp_admin_routes_are_never_in_the_catalogue_and_blocked_for_keys()
    {
        foreach (var route in Catalog.Routes)
        {
            Assert.False(PlaygroundApiKeyMiddleware.IsBlocked(route.Route, route.Method),
                $"{route.Method} {route.Route} is in the catalogue but keys are blocked from it.");
        }

        Assert.True(PlaygroundApiKeyMiddleware.IsBlocked("/api/mcp/settings", "PUT"));
        Assert.True(PlaygroundApiKeyMiddleware.IsBlocked("/api/mcp/keys/revoke-all", "POST"));
        Assert.True(PlaygroundApiKeyMiddleware.IsBlocked("/api/mcp/activity", "GET"));
        Assert.False(PlaygroundApiKeyMiddleware.IsBlocked("/api/mcp/session", "GET"));
    }

    [Fact]
    public void Mcp_admin_routes_need_an_admin_and_session_routes_need_sign_in()
    {
        var actions = Actions();
        foreach (var key in new[] { "GET /api/mcp/settings", "PUT /api/mcp/settings", "GET /api/mcp/keys", "DELETE /api/mcp/keys/{id}", "POST /api/mcp/keys/revoke-all", "GET /api/mcp/activity" })
            Assert.Equal(AuthorizationPolicies.Admin, actions[key].Policy);
        foreach (var key in new[] { "GET /api/mcp/session", "GET /api/mcp/me/toolsets", "PUT /api/mcp/me/toolsets" })
            Assert.Equal(AuthorizationPolicies.TenantUser, actions[key].Policy);
    }

    [Fact]
    public void A_catalogue_with_an_unknown_safety_or_toolset_is_rejected()
    {
        Assert.Throws<InvalidOperationException>(() => Parse("""{"version":1,"routes":[{"method":"GET","route":"/api/x","tools":["x"],"toolset":"account","safety":"maybe"}]}"""));
        Assert.Throws<InvalidOperationException>(() => Parse("""{"version":1,"routes":[{"method":"GET","route":"/api/x","tools":["x"],"toolset":"games","safety":"read"}]}"""));
        Assert.Throws<InvalidOperationException>(() => Parse("""{"version":2,"routes":[]}"""));
        Assert.Equal("x", Parse("""{"version":1,"routes":[{"method":"get","route":"/api/X/{id}","safety":"read","toolset":"admin","tools":["x","x_alias"],"poll":true}]}""")
            .Find("GET", "/api/x/{id:guid}")!.Tool);
    }

    private static McpRouteCatalog Parse(string json) => McpRouteCatalog.Parse(new MemoryStream(Encoding.UTF8.GetBytes(json)));

    private sealed record ActionInfo(bool Anonymous, bool StaffOnly, string? Policy);

    /// <summary>Every controller action as "METHOD /normalized/template".</summary>
    private static Dictionary<string, ActionInfo> Actions()
    {
        var result = new Dictionary<string, ActionInfo>(StringComparer.OrdinalIgnoreCase);
        var controllers = typeof(McpController).Assembly.GetTypes()
            .Where(t => typeof(ControllerBase).IsAssignableFrom(t) && !t.IsAbstract);
        foreach (var controller in controllers)
        {
            var name = controller.Name.EndsWith("Controller", StringComparison.Ordinal) ? controller.Name[..^"Controller".Length] : controller.Name;
            var prefixes = controller.GetCustomAttributes<RouteAttribute>(true)
                .Select(r => r.Template.Replace("[controller]", name, StringComparison.Ordinal))
                .DefaultIfEmpty("")
                .ToList();
            var controllerAuth = controller.GetCustomAttributes<AuthorizeAttribute>(true).ToList();
            var controllerAnonymous = controller.GetCustomAttributes<AllowAnonymousAttribute>(true).Any();

            foreach (var method in controller.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly))
            {
                var auth = controllerAuth.Concat(method.GetCustomAttributes<AuthorizeAttribute>(true)).ToList();
                var info = new ActionInfo(
                    controllerAnonymous || method.GetCustomAttributes<AllowAnonymousAttribute>(true).Any(),
                    auth.Any(a => a.Policy == AuthorizationPolicies.PlatformStaff),
                    method.GetCustomAttributes<AuthorizeAttribute>(true).LastOrDefault()?.Policy ?? controllerAuth.LastOrDefault()?.Policy);
                var methodRoutes = method.GetCustomAttributes<RouteAttribute>(true).Select(r => r.Template).ToList();
                foreach (var http in method.GetCustomAttributes<HttpMethodAttribute>(true))
                {
                    var templates = http.Template is not null ? [http.Template] : methodRoutes.DefaultIfEmpty("").ToList();
                    foreach (var template in templates)
                    {
                        var routes = template.StartsWith('/') || template.StartsWith("~/", StringComparison.Ordinal)
                            ? [template.TrimStart('~')]
                            : prefixes.Select(p => template.Length == 0 ? p : p + "/" + template);
                        foreach (var route in routes)
                        {
                            foreach (var verb in http.HttpMethods)
                                result.TryAdd(verb + " " + McpRouteCatalog.NormalizeTemplate(route), info);
                        }
                    }
                }
            }
        }

        return result;
    }
}
