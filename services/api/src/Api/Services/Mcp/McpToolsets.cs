namespace SaaSApp.Api.Services.Mcp;

/// <summary>The MCP toolsets (design 5.5) and the safety classes of the route catalogue (design 5.3).</summary>
public static class McpToolsets
{
    /// <summary>The MCP server's own routes (session, toolset choice). Always available, never switched off.</summary>
    public const string Core = "core";

    /// <summary>Every toolset an organization can allow or switch off, in display order.</summary>
    public static readonly IReadOnlyList<string> All =
    [
        "account", "agents", "requests", "documents", "workflow_design", "forms",
        "portals", "sign", "connectors", "reports", "admin"
    ];

    /// <summary>Toolsets on for a person who has not chosen any.</summary>
    public static readonly IReadOnlyList<string> Defaults = ["account", "agents"];

    public static bool IsKnown(string? name) =>
        name is not null && All.Contains(name, StringComparer.Ordinal);

    /// <summary>Known names only, lower case, without duplicates, in the order of <see cref="All"/>.</summary>
    public static IReadOnlyList<string> Clean(IEnumerable<string>? names)
    {
        if (names is null)
            return [];
        var wanted = new HashSet<string>(names.Select(n => (n ?? "").Trim().ToLowerInvariant()), StringComparer.Ordinal);
        return All.Where(wanted.Contains).ToList();
    }

    /// <summary>Names in <paramref name="names"/> that are not toolsets.</summary>
    public static IReadOnlyList<string> Unknown(IEnumerable<string>? names) =>
        names is null
            ? []
            : names.Select(n => (n ?? "").Trim().ToLowerInvariant()).Where(n => !IsKnown(n)).Distinct().ToList();
}

/// <summary>Safety classes of MCP routes (design 5.3).</summary>
public static class McpSafety
{
    public const string Read = "read";
    public const string Test = "test";
    public const string Draft = "draft";
    public const string DraftOrLive = "draft_or_live";
    public const string LiveIf = "live_if";
    public const string Live = "live";
    public const string Destructive = "destructive";

    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.Ordinal)
    {
        Read, Test, Draft, DraftOrLive, LiveIf, Live, Destructive
    };
}
