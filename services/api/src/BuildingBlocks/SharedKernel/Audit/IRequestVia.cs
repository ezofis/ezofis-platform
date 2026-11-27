namespace SaaSApp.SharedKernel.Audit;

/// <summary>
/// How the current request reached EZOFIS, for audit writers (timelines, request history, logs): <c>null</c> for the web
/// app and plain API keys, <c>"mcp"</c> for calls through the EZOFIS MCP server (design N-06). The API fills it from
/// <c>HttpContext.Items</c> that <c>PlaygroundApiKeyMiddleware</c> sets; background jobs have none.
/// </summary>
public interface IRequestVia
{
    RequestVia? Current { get; }
}

/// <param name="Via">Channel, e.g. <c>"mcp"</c>.</param>
/// <param name="Client">The MCP client's name (e.g. "Claude Code"), already restricted to safe characters.</param>
/// <param name="KeyHint">The key's short hint (never the key).</param>
public sealed record RequestVia(string Via, string? Client, string? KeyHint)
{
    /// <summary>"via MCP (Claude Code, key …a1b2)".</summary>
    public string Describe()
    {
        var channel = string.Equals(Via, "mcp", StringComparison.OrdinalIgnoreCase) ? "MCP" : Via;
        var parts = new[] { Client, string.IsNullOrWhiteSpace(KeyHint) ? null : $"key {KeyHint}" }
            .Where(p => !string.IsNullOrWhiteSpace(p)).ToArray();
        return parts.Length == 0 ? $"via {channel}" : $"via {channel} ({string.Join(", ", parts)})";
    }
}
