using System.Text.Json;

namespace SaaSApp.Api.Services;

/// <summary>One route a service token may call: methods plus a path template (<c>{id}</c> is one segment).</summary>
public sealed record ServiceRoute(IReadOnlyList<string> Methods, string Template)
{
    internal string[] Segments { get; } = Template.Split('/');
}

/// <summary>
/// The API routes the AI service may call with a service token. The list is the shared contract
/// <c>contracts/service-routes.json</c> (embedded in this assembly from <c>Contracts/service-routes.json</c>; CI
/// fails if the two differ, and a test in the agents suite fails if the agents call a route that is not listed).
/// Matching ignores letter case; the leading <c>/api</c> is implied.
/// </summary>
public static class ServiceRouteGuard
{
    private const string ResourceName = "service-routes.json";
    private static readonly HashSet<string> KnownMethods =
        new(StringComparer.OrdinalIgnoreCase) { "GET", "POST", "PUT", "PATCH", "DELETE" };

    private static readonly Lazy<IReadOnlyList<ServiceRoute>> Loaded = new(Load, LazyThreadSafetyMode.ExecutionAndPublication);

    /// <summary>Every route in the contract. Throws if the contract is missing or malformed.</summary>
    public static IReadOnlyList<ServiceRoute> Routes => Loaded.Value;

    /// <summary>Read the contract now, so a broken one stops the application at start-up.</summary>
    public static int Validate() => Routes.Count;

    /// <summary>Parse a contract document. Public so tests can check malformed input.</summary>
    public static IReadOnlyList<ServiceRoute> Parse(Stream json)
    {
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("routes", out var routes) || routes.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException("Service route contract has no 'routes' array.");

        var list = ParseRoutes(routes);
        if (list.Count == 0)
            throw new InvalidOperationException("Service route contract is empty.");

        // Calls the agents make only as the signed-in user. They are listed so the agents' drift test knows them,
        // and they must never be grantable to a service token.
        if (doc.RootElement.TryGetProperty("user_only_routes", out var userOnly))
        {
            if (userOnly.ValueKind != JsonValueKind.Array)
                throw new InvalidOperationException("'user_only_routes' must be an array.");
            var serviceKeys = new HashSet<string>(
                list.SelectMany(r => r.Methods.Select(m => $"{m} {r.Template.ToLowerInvariant()}")));
            foreach (var route in ParseRoutes(userOnly))
                foreach (var method in route.Methods)
                    if (serviceKeys.Contains($"{method} {route.Template.ToLowerInvariant()}"))
                        throw new InvalidOperationException(
                            $"'{method} {route.Template}' is user-only, so it cannot also be a service route.");
        }

        return list;
    }

    private static List<ServiceRoute> ParseRoutes(JsonElement routes)
    {
        var list = new List<ServiceRoute>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in routes.EnumerateArray())
        {
            var path = entry.TryGetProperty("path", out var p) ? p.GetString()?.Trim() : null;
            if (string.IsNullOrEmpty(path) || path.StartsWith('/') || path.EndsWith('/') || path.Contains("//")
                || path.IndexOfAny(new[] { '?', '*', '(', ')', '[', ']', '\\', '%', '.' }) >= 0)
                throw new InvalidOperationException($"Service route contract has an invalid path: '{path}'.");
            foreach (var segment in path.Split('/'))
                if (segment.Contains('{') && segment != "{id}")
                    throw new InvalidOperationException($"Only whole-segment {{id}} placeholders are allowed: '{path}'.");

            var methods = new List<string>();
            if (entry.TryGetProperty("methods", out var m) && m.ValueKind == JsonValueKind.Array)
                foreach (var item in m.EnumerateArray())
                {
                    var method = item.GetString()?.Trim().ToUpperInvariant();
                    if (method is null || !KnownMethods.Contains(method))
                        throw new InvalidOperationException($"Service route '{path}' has an unknown method '{method}'.");
                    methods.Add(method);
                }
            if (methods.Count == 0)
                throw new InvalidOperationException($"Service route '{path}' lists no methods.");

            foreach (var method in methods)
                if (!seen.Add($"{method} {path}"))
                    throw new InvalidOperationException($"Service route '{method} {path}' is listed twice.");

            list.Add(new ServiceRoute(methods, path));
        }

        return list;
    }

    private static IReadOnlyList<ServiceRoute> Load()
    {
        using var stream = typeof(ServiceRouteGuard).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"Embedded resource '{ResourceName}' is missing from the build.");
        return Parse(stream);
    }

    /// <summary>True when a service token may call this method and path. <paramref name="path"/> may start with /api.</summary>
    public static bool IsAllowed(string method, string path)
    {
        if (string.IsNullOrWhiteSpace(method) || string.IsNullOrWhiteSpace(path))
            return false;

        var p = path.Trim();
        // Reject path tricks outright rather than normalising them.
        if (p.Contains("..", StringComparison.Ordinal) || p.Contains("//", StringComparison.Ordinal)
            || p.Contains('\\') || p.Contains('%'))
            return false;

        if (p.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            p = p[4..];
        p = p.Trim('/');
        if (p.Length == 0)
            return false;

        var parts = p.Split('/');
        foreach (var route in Routes)
        {
            if (route.Segments.Length != parts.Length
                || !route.Methods.Contains(method, StringComparer.OrdinalIgnoreCase))
                continue;

            var match = true;
            for (var i = 0; i < parts.Length && match; i++)
                match = route.Segments[i] == "{id}"
                    ? parts[i].Length > 0
                    : string.Equals(route.Segments[i], parts[i], StringComparison.OrdinalIgnoreCase);
            if (match)
                return true;
        }

        return false;
    }
}
