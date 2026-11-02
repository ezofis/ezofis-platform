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

    private IActionResult Reply(AiGatewayReply reply)
    {
        if (reply.NotConfigured)
            return StatusCode(503, new { error = "The AI gateway staff controls are not set up on this environment (AiGateway:AdminKey and the agents' GATEWAY_ADMIN_KEY)." });
        if (reply.Status == 502)
            return StatusCode(502, new { error = "The AI service did not answer the staff request." });
        return new ContentResult { StatusCode = reply.Status, Content = reply.Body, ContentType = "application/json" };
    }
}
