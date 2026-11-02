using System.Text.RegularExpressions;

namespace SaaSApp.Api.Services;

/// <summary>
/// The API routes the AI service legitimately calls with a service token. Anything else (user management,
/// billing, tenant admin, settings, ...) is outside its remit. Built from every call in the agents' API client
/// (<c>ezofis_client.py</c>, the file fetcher and the progress reporter). Matching ignores letter case.
/// </summary>
public static class ServiceRouteGuard
{
    private sealed record Rule(HashSet<string> Methods, Regex Path);

    private static readonly string[] Get = { "GET" };
    private static readonly string[] Post = { "POST" };
    private static readonly string[] GetPost = { "GET", "POST" };
    private static readonly string[] Write = { "PATCH", "PUT", "POST" };

    private static readonly Rule[] Rules =
    {
        // Read: workflows, forms, repositories, users, master data.
        R(Get, "workflows?/all"),
        R(Get, "workflows/[^/]+"),
        R(Get, "workflows?/[^/]+/instances"),
        R(Get, "workflows/[^/]+/instances/[^/]+"),
        R(Get, "forms?/[^/]+"),
        R(Get, "repositories"),
        R(Get, "repositor(?:y|ies)/all"),
        R(Get, "repositories/[^/]+"),
        R(Get, "repositor(?:y|ies)/[^/]+/items"),
        R(Get, "users"),
        R(Get, "users/[^/]+"),
        R(Get, "masters/(?:po|vendor|gl|grn|matter)"),
        R(Get, "ap/invoices/history"),
        R(Get, "uploadAndIndex/files/by-path"),

        // Connectors (SAP, HANA, QuickBooks, Sage): lookup and match.
        R(GetPost, "connector/[^/]+/(?:hana|quickbooks|sage|sap)/purchase-orders(?:/(?:lookup|match))?"),

        // Write: what the invoice agent does to a request.
        R(Post, "billing/credits/update"),
        R(Post, "workflows/[^/]+/start/json"),
        R(Post, "workflows/instances/[^/]+/move-next"),
        R(Post, "workflows/[^/]+/instances/[^/]+/attachments"),
        R(Post, "repositories/[^/]+/items/upload"),
        R(Write, "workflows/[^/]+/instances/[^/]+/ap-agent/(?:progress|metadata)"),
        R(Write, "workflows/ap-agent/jobs/[^/]+/progress"),
    };

    private static Rule R(string[] methods, string pattern) =>
        new(new HashSet<string>(methods, StringComparer.OrdinalIgnoreCase),
            new Regex("^/" + pattern + "/?$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled,
                TimeSpan.FromMilliseconds(200)));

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

        foreach (var rule in Rules)
        {
            if (!rule.Methods.Contains(method))
                continue;
            try
            {
                if (rule.Path.IsMatch(p))
                    return true;
            }
            catch (RegexMatchTimeoutException)
            {
                return false;
            }
        }

        return false;
    }
}
