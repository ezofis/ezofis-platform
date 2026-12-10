using System.Reflection;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.OpenApi.Any;
using Microsoft.OpenApi.Interfaces;
using Microsoft.OpenApi.Models;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace SaaSApp.Api.Swagger;

/// <summary>Adds <c>x-ezofis-public: true</c> to operations marked with <see cref="PublicApiAttribute"/>.</summary>
public sealed class PublicApiOperationFilter : IOperationFilter
{
    public const string Extension = "x-ezofis-public";

    public void Apply(OpenApiOperation operation, OperationFilterContext context)
    {
        var route = PublicApiRoutes.Find(context.ApiDescription.HttpMethod, context.ApiDescription.RelativePath);
        if (IsPublic(context.MethodInfo) || route is not null)
            operation.Extensions[Extension] = new OpenApiBoolean(true);
        if (route is null)
            return;

        // The names are set in PlaygroundController.FilteredOpenApiJson: the XML comments are applied after this filter.
        operation.Extensions[PublicApiRoutes.GroupExtension] = new OpenApiString(route.Toolset);
    }

    /// <summary>True when the action or its controller carries <see cref="PublicApiAttribute"/>.</summary>
    public static bool IsPublic(MethodInfo? action) =>
        action is not null
        && (action.GetCustomAttribute<PublicApiAttribute>() is not null
            || action.DeclaringType?.GetCustomAttribute<PublicApiAttribute>(inherit: true) is not null);
}

/// <summary>
/// Adds <c>x-ezofis-lookup</c> to inputs that take an id from a list (workflow, repository, file), so the API Playground
/// can show a searchable dropdown of names and send the id. Works by input name, so new endpoints get it automatically;
/// <see cref="LookupAttribute"/> overrides the rule. Example:
/// <c>{ "list": "/api/workflows", "items": "items", "value": "id", "label": "name" }</c>.
/// </summary>
public sealed class LookupOperationFilter : IOperationFilter
{
    public const string Extension = "x-ezofis-lookup";

    public sealed record Lookup(string List, string Label, string Value = "id", string Items = "");

    private static readonly Lookup Workflows = new("/api/workflows", "name", Items: "items");
    private static readonly Lookup Repositories = new("/api/repositories", "name");

    public void Apply(OpenApiOperation operation, OperationFilterContext context)
    {
        if (operation.Parameters is null || operation.Parameters.Count == 0)
            return;

        var controller = (context.ApiDescription.ActionDescriptor as ControllerActionDescriptor)?.ControllerName;
        var overrides = context.MethodInfo?.GetCustomAttributes<LookupAttribute>().ToList() ?? [];
        var names = operation.Parameters.Select(p => p.Name).ToList();

        foreach (var parameter in operation.Parameters)
        {
            var attribute = overrides.FirstOrDefault(a => string.Equals(a.Parameter, parameter.Name, StringComparison.OrdinalIgnoreCase));
            var lookup = attribute is not null
                ? new Lookup(attribute.List, attribute.Label, attribute.Value, attribute.Items)
                : ByName(parameter.Name, controller, names);
            if (lookup is not null)
                parameter.Extensions[Extension] = ToOpenApi(lookup);
        }
    }

    /// <summary>The naming rule. <c>id</c> means the controller's own thing (workflow or repository).</summary>
    public static Lookup? ByName(string parameter, string? controller, IReadOnlyCollection<string> allParameters)
    {
        if (Is(parameter, "workflowId") || (Is(parameter, "id") && Is(controller, "Workflows")))
            return Workflows;

        if (Is(parameter, "repositoryId") || (Is(parameter, "id") && Is(controller, "Repositories")))
            return Repositories;

        if (Is(parameter, "itemId"))
        {
            // A file belongs to a repository; the list depends on the repository input of the same endpoint.
            var repository = allParameters.FirstOrDefault(p => Is(p, "repositoryId"))
                ?? (Is(controller, "Repositories") ? allParameters.FirstOrDefault(p => Is(p, "id")) : null);
            return repository is null
                ? null
                : new Lookup("/api/repositories/{" + repository + "}/items?page=1&pageSize=200", "fileName", Items: "data");
        }

        return null;
    }

    private static bool Is(string? value, string expected) =>
        string.Equals(value, expected, StringComparison.OrdinalIgnoreCase);

    private static IOpenApiExtension ToOpenApi(Lookup lookup)
    {
        var value = new OpenApiObject
        {
            ["list"] = new OpenApiString(lookup.List),
            ["value"] = new OpenApiString(lookup.Value),
            ["label"] = new OpenApiString(lookup.Label)
        };
        if (lookup.Items.Length > 0)
            value["items"] = new OpenApiString(lookup.Items);
        return value;
    }
}
