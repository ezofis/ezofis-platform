using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers.Admin;

/// <summary>
/// Staff controls and monitoring for the AI gateway: recent routing decisions, and settings that change without a redeploy.
/// EZOFIS staff only. The API checks the policy, then calls the agents' internal routes with a shared key; the browser never
/// reaches the agents' admin routes and the key never leaves the server.
/// </summary>
[ApiController]
[Route("api/admin/ai-gateway")]
[Authorize(Policy = AuthorizationPolicies.PlatformStaff)]
public sealed class AiGatewayController : ControllerBase
{
    private readonly IAiGatewayAdminClient _client;
    private readonly ILogger<AiGatewayController> _logger;

    public AiGatewayController(IAiGatewayAdminClient client, ILogger<AiGatewayController> logger)
    {
        _client = client;
        _logger = logger;
    }

    /// <summary>Settings (with which ones were changed by staff), our own boxes, Burgr's state, and a summary of recent calls.</summary>
    [HttpGet("overview")]
    public async Task<IActionResult> Overview(CancellationToken cancellationToken) =>
        Reply(await _client.SendAsync(HttpMethod.Get, "overview", null, cancellationToken));

    /// <summary>The most recent routing decisions (newest first). No prompts, answers or keys are ever included.</summary>
    [HttpGet("decisions")]
    public async Task<IActionResult> Decisions(
        [FromQuery] int limit = 100, [FromQuery] string? tenant = null, [FromQuery] bool onlyProblems = false,
        CancellationToken cancellationToken = default)
    {
        var query = $"decisions?limit={Math.Clamp(limit, 1, 1000)}&only_problems={(onlyProblems ? "true" : "false")}";
        if (!string.IsNullOrWhiteSpace(tenant))
            query += "&tenant=" + Uri.EscapeDataString(tenant.Trim());
        return Reply(await _client.SendAsync(HttpMethod.Get, query, null, cancellationToken));
    }

    /// <summary>Change gateway settings: <c>{"settings": {...}, "routing": {"goal": "...", "prompt_check": true}}</c>. The agents validate every value.</summary>
    [HttpPut("settings")]
    public async Task<IActionResult> UpdateSettings([FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        if (body.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "Send a JSON object." });

        var reply = await _client.SendAsync(HttpMethod.Put, "settings", body.GetRawText(), cancellationToken);
        if (reply.Status is >= 200 and < 300)
        {
            // An audit trail of who changed what (names only; the values are not secrets but may be long).
            var names = body.TryGetProperty("settings", out var s) && s.ValueKind == JsonValueKind.Object
                ? string.Join(",", s.EnumerateObject().Select(p => p.Name))
                : string.Empty;
            _logger.LogInformation("Staff {Staff} changed AI gateway settings: {Names} routing={Routing}",
                User.FindFirst("sub")?.Value ?? "unknown", names, body.TryGetProperty("routing", out _));
        }
        return Reply(reply);
    }

    /// <summary>Remove every staff change and go back to the environment settings.</summary>
    [HttpPost("settings/reset")]
    public async Task<IActionResult> Reset(CancellationToken cancellationToken)
    {
        var reply = await _client.SendAsync(HttpMethod.Post, "settings/reset", "{}", cancellationToken);
        if (reply.Status is >= 200 and < 300)
            _logger.LogInformation("Staff {Staff} reset AI gateway settings", User.FindFirst("sub")?.Value ?? "unknown");
        return Reply(reply);
    }

    // ---- per customer: inference points, the models and fallbacks they use, a Burgr dry run, and the customer's policy ----

    /// <summary>Customers from the catalog, with a flag for the ones that have their own gateway policy.</summary>
    [HttpGet("tenants")]
    public async Task<IActionResult> Tenants(CancellationToken cancellationToken) =>
        Reply(await _client.SendAsync(HttpMethod.Get, "tenants", null, cancellationToken));

    /// <summary>One customer: its inference points with the model and fallback route each uses (and where that comes from), the models it can choose, and its policy.</summary>
    [HttpGet("tenants/{tenantId}")]
    public async Task<IActionResult> Tenant(string tenantId, CancellationToken cancellationToken) =>
        SafeSegment(tenantId) is { } id
            ? Reply(await _client.SendAsync(HttpMethod.Get, $"tenants/{id}", null, cancellationToken))
            : BadSegment();

    /// <summary>Ask Burgr what it would choose for a built-in sample of one inference point. No model is called and no customer data is sent.</summary>
    [HttpPost("tenants/{tenantId}/sample")]
    public async Task<IActionResult> Sample(string tenantId, [FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (body.ValueKind != JsonValueKind.Object) return BadRequest(new { error = "Send a JSON object." });
        return Reply(await _client.SendAsync(HttpMethod.Post, $"tenants/{id}/sample", body.GetRawText(), cancellationToken));
    }

    /// <summary>Set (or, with no model, remove) the model and fallbacks of one inference point for one customer.</summary>
    [HttpPut("tenants/{tenantId}/agents/{agentSlug}")]
    public Task<IActionResult> SetAgentModel(string tenantId, string agentSlug, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Write($"tenants/{{0}}/agents/{{1}}", "AI gateway model for an inference point", body, cancellationToken, tenantId, agentSlug);

    /// <summary>Set the customer's default model and fallbacks (used by every inference point that has no model of its own).</summary>
    [HttpPut("tenants/{tenantId}/default")]
    public Task<IActionResult> SetTenantDefault(string tenantId, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Write("tenants/{0}/default", "AI gateway default model", body, cancellationToken, tenantId);

    /// <summary>Change the customer's gateway policy: smart retry, governance screen, what Burgr may read, our own models, pins. A null value removes the customer's own setting.</summary>
    [HttpPut("tenants/{tenantId}/policy")]
    public Task<IActionResult> SetTenantPolicy(string tenantId, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Write("tenants/{0}/policy", "AI gateway customer policy", body, cancellationToken, tenantId);

    private async Task<IActionResult> Write(string template, string what, JsonElement body, CancellationToken cancellationToken, params string[] segments)
    {
        var safe = new string[segments.Length];
        for (var i = 0; i < segments.Length; i++)
        {
            if (SafeSegment(segments[i]) is not { } id) return BadSegment();
            safe[i] = id;
        }
        if (body.ValueKind != JsonValueKind.Object) return BadRequest(new { error = "Send a JSON object." });

        var reply = await _client.SendAsync(HttpMethod.Put, string.Format(template, safe.Cast<object>().ToArray()), body.GetRawText(), cancellationToken);
        if (reply.Status is >= 200 and < 300)
            _logger.LogInformation("Staff {Staff} changed {What} for {Target}", User.FindFirst("sub")?.Value ?? "unknown", what, string.Join("/", safe));
        return Reply(reply);
    }

    /// <summary>An id that is safe to put in a path to the agents: letters, digits, dot, dash, underscore. Anything else is refused.</summary>
    public static string? SafeSegment(string? value)
    {
        var text = value?.Trim();
        if (string.IsNullOrEmpty(text) || text.Length > 128 || text is "." or "..") return null;
        foreach (var ch in text)
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '.' or '-' or '_')) return null;
        return text;
    }

    private IActionResult BadSegment() => BadRequest(new { error = "That customer or inference point id is not valid." });

    private IActionResult Reply(AiGatewayReply reply)
    {
        if (reply.NotConfigured)
            return StatusCode(503, new { error = "The AI gateway staff controls are not set up on this environment (AiGateway:AdminKey and the agents' GATEWAY_ADMIN_KEY)." });
        if (reply.Status == 502)
            return StatusCode(502, new { error = "The AI service did not answer the staff request." });
        return new ContentResult { StatusCode = reply.Status, Content = reply.Body, ContentType = "application/json" };
    }
}
