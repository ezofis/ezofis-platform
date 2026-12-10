using System.Reflection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ApiExplorer;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.OpenApi.Any;
using Microsoft.OpenApi.Models;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Swagger;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace SaaSApp.Api.Tests;

/// <summary>Which endpoints are public (open to API keys and listed in the playground) and the dropdown hints.</summary>
public class PlaygroundPublicApiTests
{
    /// <summary>
    /// The public API. Changing this list changes what customers' keys can call, so it is a deliberate step:
    /// add <c>[PublicApi]</c> to the endpoint and add it here in the same PR.
    /// </summary>
    private static readonly string[] ExpectedPublic =
    [
        "GET api/workflows",
        "GET api/workflows/{id:guid}",
        "POST api/workflows/{id:guid}/start",
        "POST api/workflows/{id:guid}/start/json",
        "GET api/workflows/inbox",
        "POST api/workflows/instances/{instanceId:guid}/move-next",
        "GET api/repositories",
        "GET api/repositories/{id:guid}",
        "GET api/repositories/{id:guid}/items/filter-fields",
        "GET api/repositories/{id:guid}/items",
        "POST api/repositories/{id:guid}/items/query",
        "GET api/repositories/{id:guid}/items/facets/{fieldName}",
        "GET api/repositories/{id:guid}/items/{itemId:guid}",
        "POST api/repositories/{id:guid}/items/upload-archive",
        "POST api/repositories/{id:guid}/items/upload",
        "GET api/repositories/{id:guid}/items/{itemId:guid}/file",
        "POST api/uploadAndIndex/uploadForOcr"
    ];

    [Fact]
    public void Only_the_agreed_endpoints_are_public()
    {
        // Routes are case-insensitive ([controller] gives "Workflows").
        var actual = PublicActions().Select(a => a.Route.ToLowerInvariant()).Order().ToList();
        Assert.Equal(ExpectedPublic.Select(r => r.ToLowerInvariant()).Order().ToList(), actual);
    }

    [Fact]
    public void Catalogue_routes_are_public_only_outside_admin_account_and_blocked_paths()
    {
        var catalogue = SaaSApp.Api.Services.Mcp.McpRouteCatalog.LoadEmbedded().Routes.ToList();
        var publicRoutes = catalogue.Where(r => SaaSApp.Api.Swagger.PublicApiRoutes.Find(r.Method, r.Route) is not null).ToList();

        Assert.NotEmpty(publicRoutes);
        Assert.DoesNotContain(publicRoutes, r => r.Toolset is "admin" or "account");
        Assert.DoesNotContain(publicRoutes, r => SaaSApp.Api.Middleware.PlaygroundApiKeyMiddleware.IsBlocked(
            new Microsoft.AspNetCore.Http.PathString(r.Route), r.Method));
        // Most carry the catalogue's name; the few without one (portals, builder steps) keep the code's summary.
        Assert.True(publicRoutes.Count(r => !string.IsNullOrWhiteSpace(r.Title)) > publicRoutes.Count * 3 / 4);
        // Every area of the Playground has calls.
        foreach (var area in new[] { "requests", "workflow_design", "documents", "forms", "connectors", "reports", "sign", "portals", "agents" })
            Assert.Contains(publicRoutes, r => r.Toolset == area);
        // Every listed tool is still in the catalogue (a renamed tool would quietly drop out of the public API).
        var tools = catalogue.SelectMany(r => r.Tools).ToHashSet();
        Assert.All(SaaSApp.Api.Swagger.PublicApiRoutes.Tools, name => Assert.Contains(name, tools));
        Assert.Equal(SaaSApp.Api.Swagger.PublicApiRoutes.Tools.Count, publicRoutes.Count);
        // Admin routes stay private even though MCP keys may call them.
        Assert.Contains(catalogue, r => r.Toolset == "admin");
        Assert.All(catalogue.Where(r => r.Toolset is "admin" or "account"),
            r => Assert.Null(SaaSApp.Api.Swagger.PublicApiRoutes.Find(r.Method, r.Route)));
    }

    [Fact]
    public void Sign_in_admin_and_playground_endpoints_are_never_public()
    {
        var wrong = PublicActions()
            .Where(a => a.Controller.Namespace is { } ns
                        && (ns.EndsWith(".Auth", StringComparison.Ordinal)
                            || ns.EndsWith(".Admin", StringComparison.Ordinal)
                            || ns.EndsWith(".Playground", StringComparison.Ordinal)))
            .Select(a => a.Route)
            .ToList();
        Assert.Empty(wrong);
    }

    [Fact]
    public void Public_operations_are_tagged_in_the_openapi_description()
    {
        var operation = new OpenApiOperation();
        new PublicApiOperationFilter().Apply(operation, Context(typeof(WorkflowsController), nameof(WorkflowsController.List)));
        Assert.True(operation.Extensions.ContainsKey(PublicApiOperationFilter.Extension));

        var other = new OpenApiOperation();
        new PublicApiOperationFilter().Apply(other, Context(typeof(WorkflowsController), nameof(WorkflowsController.GetMySent)));
        Assert.False(other.Extensions.ContainsKey(PublicApiOperationFilter.Extension));
    }

    [Theory]
    [InlineData("workflowId", "Anything", "/api/workflows", "name", "items")]
    [InlineData("id", "Workflows", "/api/workflows", "name", "items")]
    [InlineData("repositoryId", "Anything", "/api/repositories", "name", "")]
    [InlineData("id", "Repositories", "/api/repositories", "name", "")]
    public void Ids_get_a_dropdown_from_their_list(string parameter, string controller, string list, string label, string items)
    {
        var lookup = LookupOperationFilter.ByName(parameter, controller, [parameter]);
        Assert.NotNull(lookup);
        Assert.Equal(list, lookup!.List);
        Assert.Equal(label, lookup.Label);
        Assert.Equal("id", lookup.Value);
        Assert.Equal(items, lookup.Items);
    }

    [Fact]
    public void A_file_dropdown_follows_the_chosen_repository()
    {
        var lookup = LookupOperationFilter.ByName("itemId", "Repositories", ["id", "itemId"]);
        Assert.NotNull(lookup);
        Assert.StartsWith("/api/repositories/{id}/items", lookup!.List);
        Assert.Equal("fileName", lookup.Label);
        Assert.Equal("data", lookup.Items);
    }

    [Theory]
    [InlineData("id", "Forms")]        // "id" of something without a list rule
    [InlineData("itemId", "Forms")]    // a file id with no repository input
    [InlineData("pageSize", "Workflows")]
    public void Other_inputs_get_no_dropdown(string parameter, string controller)
    {
        Assert.Null(LookupOperationFilter.ByName(parameter, controller, [parameter]));
    }

    [Fact]
    public void The_filter_adds_the_hint_to_the_parameter()
    {
        var operation = new OpenApiOperation
        {
            Parameters = [new OpenApiParameter { Name = "id" }, new OpenApiParameter { Name = "pageSize" }]
        };

        new LookupOperationFilter().Apply(operation, Context(typeof(WorkflowsController), nameof(WorkflowsController.List)));

        var hint = Assert.IsType<OpenApiObject>(operation.Parameters[0].Extensions[LookupOperationFilter.Extension]);
        Assert.Equal("/api/workflows", ((OpenApiString)hint["list"]).Value);
        Assert.Equal("name", ((OpenApiString)hint["label"]).Value);
        Assert.Empty(operation.Parameters[1].Extensions);
    }

    [Fact]
    public void A_lookup_attribute_overrides_the_naming_rule()
    {
        var operation = new OpenApiOperation { Parameters = [new OpenApiParameter { Name = "id" }] };

        new LookupOperationFilter().Apply(operation, Context(typeof(LookupSample), nameof(LookupSample.Get)));

        var hint = (OpenApiObject)operation.Parameters[0].Extensions[LookupOperationFilter.Extension];
        Assert.Equal("/api/forms", ((OpenApiString)hint["list"]).Value);
        Assert.Equal("title", ((OpenApiString)hint["label"]).Value);
        Assert.Equal("formId", ((OpenApiString)hint["value"]).Value);
    }

    // ---- helpers ----

    private sealed record PublicAction(Type Controller, string Route);

    /// <summary>Every [PublicApi] action in the API, as "METHOD route" (route without the leading slash).</summary>
    private static List<PublicAction> PublicActions()
    {
        var controllers = typeof(WorkflowsController).Assembly.GetTypes()
            .Where(t => typeof(ControllerBase).IsAssignableFrom(t) && !t.IsAbstract);
        var result = new List<PublicAction>();
        foreach (var controller in controllers)
        {
            var prefixes = controller.GetCustomAttributes<RouteAttribute>()
                .Select(r => r.Template.Replace("[controller]", controller.Name[..^"Controller".Length], StringComparison.Ordinal))
                .DefaultIfEmpty("")
                .ToList();
            foreach (var method in controller.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly))
            {
                if (!PublicApiOperationFilter.IsPublic(method))
                    continue;
                foreach (var http in method.GetCustomAttributes<HttpMethodAttribute>())
                {
                    var template = http.Template ?? "";
                    var routes = template.StartsWith('/')
                        ? [template.TrimStart('/')]
                        : prefixes.Select(prefix => template.Length == 0 ? prefix : prefix + "/" + template);
                    foreach (var route in routes.Distinct())
                        result.Add(new PublicAction(controller, http.HttpMethods.Single() + " " + route));
                }
            }
        }
        return result;
    }

    private static OperationFilterContext Context(Type controller, string action)
    {
        var method = controller.GetMethod(action)!;
        var description = new ApiDescription
        {
            ActionDescriptor = new ControllerActionDescriptor
            {
                ControllerName = controller.Name[..^"Controller".Length],
                ActionName = action,
                MethodInfo = method,
                ControllerTypeInfo = controller.GetTypeInfo()
            }
        };
        return new OperationFilterContext(description, null!, new SchemaRepository(), method);
    }

    private sealed class LookupSample : ControllerBase
    {
        [Lookup("id", "/api/forms", "title", Value = "formId")]
        public IActionResult Get(Guid id) => Ok(id);
    }
}
