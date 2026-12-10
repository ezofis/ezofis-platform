using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.MultiTenancy;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.Playground;

/// <summary>
/// The public description of the EZOFIS API, for anyone (AI coding tools, Postman, code generators): the public
/// (<c>[PublicApi]</c>) operations only, with everything private taken out. No internal endpoints, no sign-in or
/// tenant details (keys decide the organization, so <c>X-Tenant-Id</c> is removed), no schemas the public operations
/// don't use, and the only security scheme is the API key header. <see cref="BuildLlmsTxt"/> turns it into a short
/// plain-text guide (llms.txt) for AI assistants.
/// </summary>
public static class PublicApiDocument
{
    public const string Title = "EZOFIS API";

    public const string Summary =
        "Public REST API of EZOFIS: workflows (start requests, My Inbox, approve and move on, build and publish), folders and " +
        "documents, forms and entries, integrations, reports, e-sign, portals and AI agents. Call it with an API key in the X-API-Key header.";

    private const string SchemaRefPrefix = "#/components/schemas/";
    private static readonly string[] Methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

    /// <summary>
    /// Takes the playground's filtered OpenAPI JSON (public operations only) and removes the private parts.
    /// The result has no <c>servers</c>; add the caller's site with <see cref="WithServer"/>.
    /// </summary>
    public static string Strip(string filteredOpenApiJson)
    {
        var root = JsonNode.Parse(filteredOpenApiJson)!.AsObject();

        root["info"] = new JsonObject
        {
            ["title"] = Title,
            ["version"] = "v1",
            ["description"] = Summary + " Create a key in the API Playground (/playground/) while signed in to EZOFIS. " +
                              "Read-only keys can call GET endpoints and searches that only read. Limit: about 60 calls a minute per key."
        };
        root.Remove("servers");
        root.Remove("tags");
        root["security"] = new JsonArray(new JsonObject { ["ApiKey"] = new JsonArray() });

        var paths = root["paths"] as JsonObject ?? new JsonObject();
        foreach (var (_, item) in paths)
        {
            if (item is not JsonObject pathItem)
                continue;
            RemoveTenantHeader(pathItem);
            foreach (var method in Methods)
            {
                if (pathItem[method] is JsonObject operation)
                {
                    RemoveTenantHeader(operation);
                    operation.Remove("security");
                }
            }
        }

        var schemas = root["components"]?["schemas"] as JsonObject;
        var kept = new JsonObject();
        if (schemas is not null)
        {
            foreach (var name in ReachableSchemas(paths, schemas))
                kept[name] = schemas[name]!.DeepClone();
        }

        root["components"] = new JsonObject
        {
            ["schemas"] = kept,
            ["securitySchemes"] = new JsonObject
            {
                ["ApiKey"] = new JsonObject
                {
                    ["type"] = "apiKey",
                    ["in"] = "header",
                    ["name"] = PlaygroundApiKeys.HeaderName,
                    ["description"] = "Your EZOFIS API key (pg_…). Keep it out of source code and browsers."
                }
            }
        };

        return root.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    /// <summary>The stripped document with <c>servers</c> set to <paramref name="baseUrl"/> (e.g. https://dev.ezofis.com).</summary>
    public static string WithServer(string strippedJson, string baseUrl)
    {
        var root = JsonNode.Parse(strippedJson)!.AsObject();
        root["servers"] = new JsonArray(new JsonObject { ["url"] = baseUrl.TrimEnd('/') });
        return root.ToJsonString(new JsonSerializerOptions { WriteIndented = true });
    }

    /// <summary>A short guide for AI coding assistants (the llms.txt format: a title, a summary, then sections).</summary>
    public static string BuildLlmsTxt(string strippedJson, string baseUrl, int rateLimitPerMinute)
    {
        var site = baseUrl.TrimEnd('/');
        var root = JsonNode.Parse(strippedJson)!.AsObject();
        var text = new StringBuilder();

        text.AppendLine("# " + Title).AppendLine();
        text.AppendLine("> " + Summary).AppendLine();
        text.AppendLine("- Base URL: " + site);
        text.AppendLine("- OpenAPI description: " + site + "/api/playground/openapi.json");
        text.AppendLine("- Get an API key: " + site + "/playground/ (sign in to EZOFIS, then API Keys)").AppendLine();

        text.AppendLine("## Authentication").AppendLine();
        text.AppendLine("- Send the key on every call: `" + PlaygroundApiKeys.HeaderName + ": <key>`. Do not also send an Authorization header.");
        text.AppendLine("- A key acts as its owner, in one organization. No tenant or organization header is needed.");
        text.AppendLine("- Read-only keys can call GET endpoints and searches that only read. Anything that changes data needs a read-write key.");
        text.AppendLine("- Limit: " + rateLimitPerMinute + " calls a minute per key. Over the limit you get 429 with Retry-After.");
        text.AppendLine("- Keep the key out of source code, logs and web pages. Read it from an environment variable, e.g. `EZOFIS_API_KEY`.").AppendLine();

        text.AppendLine("## Errors").AppendLine();
        text.AppendLine("Errors are JSON: `{ \"error\": \"…\" }`.");
        text.AppendLine("- 400: invalid input");
        text.AppendLine("- 401: missing, unknown, revoked or expired key");
        text.AppendLine("- 403: read-only key on a write call, or an endpoint that is not part of the public API");
        text.AppendLine("- 404: not found, or not visible to the key owner");
        text.AppendLine("- 429: too many calls (wait for Retry-After)").AppendLine();

        text.AppendLine("## Ids").AppendLine();
        text.AppendLine("Ids are GUIDs. Get them from the list endpoints before using them, never guess them:");
        text.AppendLine("- workflow ids: `GET /api/Workflows` (field `items[].id`, name in `items[].name`)");
        text.AppendLine("- repository ids: `GET /api/repositories` (field `[].id`, name in `[].name`)");
        text.AppendLine("- file (item) ids: `GET /api/repositories/{id}/items` (field `data[].id`, name in `data[].fileName`)").AppendLine();

        text.AppendLine("## Endpoints").AppendLine();
        foreach (var group in Operations(root).GroupBy(o => o.Tag).OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase))
        {
            text.AppendLine("### " + group.Key).AppendLine();
            foreach (var op in group.OrderBy(o => o.Path, StringComparer.OrdinalIgnoreCase))
            {
                text.Append("- `").Append(op.Method).Append(' ').Append(op.Path).Append('`');
                if (op.Summary.Length > 0)
                    text.Append(": ").Append(op.Summary);
                text.AppendLine();
                foreach (var p in op.Parameters)
                    text.AppendLine("  - " + p);
            }
            text.AppendLine();
        }

        return text.ToString().TrimEnd() + "\n";
    }

    private sealed record Operation(string Method, string Path, string Tag, string Summary, IReadOnlyList<string> Parameters);

    private static IEnumerable<Operation> Operations(JsonObject root)
    {
        if (root["paths"] is not JsonObject paths)
            yield break;
        foreach (var (path, item) in paths)
        {
            if (item is not JsonObject pathItem)
                continue;
            foreach (var method in Methods)
            {
                if (pathItem[method] is not JsonObject op)
                    continue;
                var tag = (op["tags"] as JsonArray)?.FirstOrDefault()?.GetValue<string>() ?? "Other";
                var summary = OneLine(op["summary"]?.GetValue<string>() ?? "");
                var parameters = (op["parameters"] as JsonArray ?? [])
                    .OfType<JsonObject>()
                    .Select(DescribeParameter)
                    .ToList();
                yield return new Operation(method.ToUpperInvariant(), path, tag, summary, parameters);
            }
        }
    }

    private static string DescribeParameter(JsonObject p)
    {
        var name = p["name"]?.GetValue<string>() ?? "";
        var where = p["in"]?.GetValue<string>() ?? "";
        var required = p["required"]?.GetValue<bool>() == true ? ", required" : "";
        var line = $"`{name}` ({where}{required})";
        if (p["x-ezofis-lookup"] is JsonObject lookup)
            line += $": id from `GET {lookup["list"]?.GetValue<string>()}`";
        return line;
    }

    /// <summary>The first sentence only (the rest is often detail for maintainers), at most 160 characters.</summary>
    public static string OneLine(string value)
    {
        var line = string.Join(' ', value.Replace("**", "").Split(new[] { '\r', '\n', ' ' }, StringSplitOptions.RemoveEmptyEntries));
        var end = line.IndexOf(". ", StringComparison.Ordinal);
        if (end > 0)
            line = line[..(end + 1)];
        return line.Length > 160 ? line[..157].TrimEnd() + "..." : line;
    }

    private static void RemoveTenantHeader(JsonObject owner)
    {
        if (owner["parameters"] is not JsonArray parameters)
            return;
        for (var i = parameters.Count - 1; i >= 0; i--)
        {
            if (parameters[i] is JsonObject p
                && string.Equals(p["in"]?.GetValue<string>(), "header", StringComparison.OrdinalIgnoreCase)
                && string.Equals(p["name"]?.GetValue<string>(), HttpTenantProvider.TenantIdHeaderName, StringComparison.OrdinalIgnoreCase))
            {
                parameters.RemoveAt(i);
            }
        }
        if (parameters.Count == 0)
            owner.Remove("parameters");
    }

    /// <summary>Schema names used by the public operations, directly or through other schemas.</summary>
    private static List<string> ReachableSchemas(JsonNode paths, JsonObject schemas)
    {
        var found = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var queue = new Queue<JsonNode>();
        queue.Enqueue(paths);
        while (queue.Count > 0)
        {
            foreach (var name in Refs(queue.Dequeue()))
            {
                if (seen.Add(name) && schemas[name] is { } schema)
                {
                    found.Add(name);
                    queue.Enqueue(schema);
                }
            }
        }
        return found;
    }

    private static IEnumerable<string> Refs(JsonNode node)
    {
        switch (node)
        {
            case JsonObject obj:
                foreach (var (key, value) in obj)
                {
                    if (key == "$ref" && value?.GetValue<string>() is { } reference && reference.StartsWith(SchemaRefPrefix, StringComparison.Ordinal))
                        yield return reference[SchemaRefPrefix.Length..];
                    else if (value is not null)
                        foreach (var name in Refs(value))
                            yield return name;
                }
                break;
            case JsonArray array:
                foreach (var item in array)
                    if (item is not null)
                        foreach (var name in Refs(item))
                            yield return name;
                break;
        }
    }
}
