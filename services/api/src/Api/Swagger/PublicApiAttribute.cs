namespace SaaSApp.Api.Swagger;

/// <summary>
/// Marks an endpoint (or every endpoint of a controller) as part of the public EZOFIS API: supported for customers,
/// kept stable and listed in the API Playground reference. Playground API keys (<c>X-API-Key</c>) may call only
/// these endpoints (and the playground's own key endpoints). Normal signed-in calls are not affected.
/// Mark an endpoint only when it is ready to be supported: changing or removing it later needs one release of warning.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method, Inherited = true)]
public sealed class PublicApiAttribute : Attribute;

/// <summary>
/// Tells the API Playground which list fills an input, so it can show a dropdown of names and send the id.
/// Most inputs get this from the naming rule in <see cref="LookupOperationFilter"/>; use this attribute for exceptions.
/// </summary>
[AttributeUsage(AttributeTargets.Method, AllowMultiple = true)]
public sealed class LookupAttribute : Attribute
{
    /// <param name="parameter">The input name, for example <c>workflowId</c>.</param>
    /// <param name="list">The list endpoint, for example <c>/api/workflows</c>. May contain another input, e.g. <c>/api/repositories/{id}/items</c>.</param>
    /// <param name="label">The field to show, for example <c>name</c>.</param>
    public LookupAttribute(string parameter, string list, string label)
    {
        Parameter = parameter;
        List = list;
        Label = label;
    }

    public string Parameter { get; }
    public string List { get; }
    public string Label { get; }

    /// <summary>The field to send. Defaults to <c>id</c>.</summary>
    public string Value { get; init; } = "id";

    /// <summary>Where the rows are in the list response (<c>items</c>, <c>data</c>); empty when the response is the array itself.</summary>
    public string Items { get; init; } = "";
}
