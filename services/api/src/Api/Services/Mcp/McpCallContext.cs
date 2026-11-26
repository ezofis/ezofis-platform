namespace SaaSApp.Api.Services.Mcp;

/// <summary>
/// An MCP call, put on <c>HttpContext.Items</c> by <c>PlaygroundApiKeyMiddleware</c> after every MCP check passed, so audit
/// writers can say "via MCP (client, key hint)" (design 3.6, N-06). The plain items <see cref="ViaItem"/>,
/// <see cref="ClientItem"/> and <see cref="KeyHintItem"/> carry the same values for code that should not depend on this type.
/// </summary>
public sealed record McpCallContext(string Client, string KeyHint, string Scope, McpRoute Route, string? Tool)
{
    /// <summary><c>HttpContext.Items</c> key of this record.</summary>
    public const string ItemKey = "McpCall";

    /// <summary><c>HttpContext.Items["Via"]</c> = <see cref="ViaMcp"/> on MCP calls.</summary>
    public const string ViaItem = "Via";
    public const string ClientItem = "Via.Client";
    public const string KeyHintItem = "Via.KeyHint";
    public const string ViaMcp = "mcp";

    /// <summary>Request header with the tool name the MCP server is running (logged only, never trusted for access).</summary>
    public const string ToolHeader = "X-Ezofis-Tool";

    public static McpCallContext? From(HttpContext context) =>
        context.Items.TryGetValue(ItemKey, out var value) ? value as McpCallContext : null;

    /// <summary>"via MCP (Claude Code, key …a1b2)" style text for timelines and logs.</summary>
    public string Describe() => $"via MCP ({Client}, key {KeyHint})";
}
