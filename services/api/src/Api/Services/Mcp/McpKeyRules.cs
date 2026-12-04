using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Services.Playground;
using SaaSApp.Playground.Infrastructure;

namespace SaaSApp.Api.Services.Mcp;

/// <summary>The answer of <see cref="McpKeyRules"/>: a refusal (status, code, message) or the allowed call.</summary>
public sealed record McpDecision(int Status, string? Error, string? Message, string? RetryAfter, McpCallContext? Call, string? Client)
{
    public bool Allowed => Call is not null;

    public static McpDecision Allow(McpCallContext call) => new(StatusCodes.Status200OK, null, null, null, call, call.Client);

    public static McpDecision Refuse(int status, string error, string message, string? client = null, string? retryAfter = null) =>
        new(status, error, message, retryAfter, null, client);
}

/// <summary>
/// The MCP rules for a key with scope <c>mcp</c> or <c>mcp-read</c> (design 4.2 steps 2-8), in this order: attestation
/// (<c>mcp_server_only</c>), platform and organization switch (<c>mcp_disabled</c>), the owner's "Use MCP" permission
/// (<c>mcp_not_allowed</c>), the route catalogue instead of <c>[PublicApi]</c> (<c>not_in_mcp</c>), read rules
/// (<c>read_only_key</c>), the organization's toolsets (<c>toolset_off_for_organization</c>) and the limits
/// (<c>rate_limited</c>, <c>tenant_mcp_limit</c>, <c>destructive_limit</c>).
/// </summary>
public sealed partial class McpKeyRules
{
    private readonly McpAttestation _attestation;
    private readonly IMcpAccessService _access;
    private readonly McpRouteCatalog _catalog;
    private readonly McpRateLimiter _limiter;
    private readonly IOptionsMonitor<McpOptions> _options;

    public McpKeyRules(
        McpAttestation attestation,
        IMcpAccessService access,
        McpRouteCatalog catalog,
        McpRateLimiter limiter,
        IOptionsMonitor<McpOptions> options)
    {
        _attestation = attestation;
        _access = access;
        _catalog = catalog;
        _limiter = limiter;
        _options = options;
    }

    /// <param name="context">The request.</param>
    /// <param name="pass">The checked key or connection.</param>
    /// <param name="ct">Cancellation.</param>
    /// <param name="attestedHash">
    /// Hash of the credential the MCP server signed, when it is not <see cref="PlaygroundKeyPass.KeyHash"/> (OAuth).
    /// </param>
    public async Task<McpDecision> CheckAsync(
        HttpContext context, PlaygroundKeyPass pass, CancellationToken ct, string? attestedHash = null)
    {
        var request = context.Request;
        var method = request.Method;

        var client = _attestation.Verify(
            request.Headers[McpAttestation.HeaderName].ToString(), method, SignedPaths(context), attestedHash ?? pass.KeyHash);
        if (client is null)
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "mcp_server_only",
                "MCP keys work only through the EZOFIS MCP server.");

        if (!_options.CurrentValue.Enabled)
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "mcp_disabled",
                "MCP is switched off in EZOFIS at the moment.", client);

        var access = await _access.GetAsync(pass, ct);
        if (!access.OrganizationEnabled)
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "mcp_disabled",
                "MCP is switched off for your organization. Ask your EZOFIS admin to switch it on.", client);
        if (!access.HasPermission)
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "mcp_not_allowed",
                "Your role does not have the \"Use MCP\" permission. Ask your EZOFIS admin.", client);

        // No matched endpoint (unknown path) is refused too: MCP keys reach only what the catalogue lists.
        var route = _catalog.Find(method, context.GetEndpoint());
        if (route is null)
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "not_in_mcp",
                "This EZOFIS action is not available through MCP.", client);

        var scope = PlaygroundKeyScope.Normalize(pass.Key.Scope);
        if (route.Safety != McpSafety.Read && (scope == PlaygroundKeyScope.McpRead || access.ReadOnlyKeys))
        {
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "read_only_key",
                scope == PlaygroundKeyScope.McpRead
                    ? "This MCP key is read-only, so it can't do this. Use a read-write MCP key."
                    : "Your organization allows read-only MCP use only, so this key can't change anything.",
                client);
        }

        if (route.Toolset != McpToolsets.Core && !access.ToolsetsAllowed.Contains(route.Toolset, StringComparer.Ordinal))
            return McpDecision.Refuse(StatusCodes.Status403Forbidden, "toolset_off_for_organization",
                $"Your organization has switched off the \"{route.Toolset}\" toolset for MCP.", client);

        switch (_limiter.TryAcquire(pass.KeyHash, pass.Key.TenantId, IsDryRun(request, route) ? route with { Safety = McpSafety.Read } : route))
        {
            case McpLimit.Key:
                return McpDecision.Refuse(StatusCodes.Status429TooManyRequests, "rate_limited",
                    $"Too many calls. An MCP key may make {_limiter.PerKeyPerMinute} calls a minute.", client, "60");
            case McpLimit.Tenant:
                return McpDecision.Refuse(StatusCodes.Status429TooManyRequests, "tenant_mcp_limit",
                    $"Your organization's MCP keys together may make {_limiter.PerTenantPerMinute} calls a minute.", client, "60");
            case McpLimit.Destructive:
                return McpDecision.Refuse(StatusCodes.Status429TooManyRequests, "destructive_limit",
                    $"An MCP key may make {_limiter.DestructivePerHour} calls that cannot be undone an hour.", client, "3600");
        }

        return McpDecision.Allow(new McpCallContext(client, pass.Key.KeyHint, scope, route, ToolName(request)));
    }

    /// <summary>
    /// Destructive routes that answer <c>?dry_run=true</c> with counts and change nothing (design N-16). The MCP server reads
    /// them for confirmation facts, so such a preview does not use up the key's hourly destructive limit. Any other route
    /// with <c>dry_run</c> still counts: only these honour it.
    /// </summary>
    internal static readonly IReadOnlySet<string> DryRunRoutes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        McpRouteCatalog.Key("DELETE", "/api/repositories/{id}/permanent"),
        McpRouteCatalog.Key("POST", "/api/retention/approvals/bulk"),
    };

    internal static bool IsDryRun(HttpRequest request, McpRoute route) =>
        route.Safety == McpSafety.Destructive
        && string.Equals(request.Query["dry_run"].ToString(), "true", StringComparison.OrdinalIgnoreCase)
        && DryRunRoutes.Contains(McpRouteCatalog.Key(route.Method, route.Route));

    /// <summary>The path as the MCP server sent it (raw, without the query) and as ASP.NET decoded it.</summary>
    private static IEnumerable<string> SignedPaths(HttpContext context)
    {
        var decoded = (context.Request.PathBase + context.Request.Path).Value ?? "";
        yield return decoded;
        var raw = context.Features.Get<IHttpRequestFeature>()?.RawTarget;
        if (!string.IsNullOrEmpty(raw))
        {
            var q = raw.IndexOf('?');
            yield return q >= 0 ? raw[..q] : raw;
        }
    }

    /// <summary>The tool name from <c>X-Ezofis-Tool</c>, only if it looks like one (it is logged, never trusted).</summary>
    public static string? ToolName(HttpRequest request)
    {
        var value = request.Headers[McpCallContext.ToolHeader].ToString().Trim();
        return ToolPattern().IsMatch(value) ? value : null;
    }

    [GeneratedRegex("^[a-z][a-z0-9_]{0,63}$")]
    private static partial Regex ToolPattern();
}
