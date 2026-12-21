using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// The prompt a workflow's Prompt agent step uses, one per tenant, workflow and step (<c>classification</c> / <c>ocr_to_json</c>).
/// The prompts live in the agents service's catalog table; this reads and saves them there for the signed-in tenant only.
/// Admins only, like saving the workflow itself.
/// </summary>
[ApiController]
[Route("api/workflows/{workflowId:guid}/prompt-agent/prompts/{step}")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class PromptAgentPromptsController : ControllerBase
{
    private const string AgentPath = "/api/agents/prompt-agent/prompt";
    private static readonly string[] Steps = ["classification", "ocr_to_json"];
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ITenantProvider _tenantProvider;
    private readonly AgentsChatOptions _agents;
    private readonly ILogger<PromptAgentPromptsController> _logger;

    public PromptAgentPromptsController(
        IHttpClientFactory httpClientFactory,
        ITenantProvider tenantProvider,
        IOptions<AgentsChatOptions> agents,
        ILogger<PromptAgentPromptsController> logger)
    {
        _httpClientFactory = httpClientFactory;
        _tenantProvider = tenantProvider;
        _agents = agents.Value;
        _logger = logger;
    }

    public sealed record PromptAgentPromptDto(string Step, string Prompt, string? Model);

    public sealed record SavePromptAgentPromptRequest(string? Prompt, string? Model);

    /// <summary>The saved prompt of this workflow step; an empty prompt when none is saved yet.</summary>
    [HttpGet]
    [ProducesResponseType(typeof(PromptAgentPromptDto), StatusCodes.Status200OK)]
    public async Task<IActionResult> Get(Guid workflowId, string step, CancellationToken cancellationToken)
    {
        if (Check(step) is { } bad)
            return bad;
        var url = AgentUrl();
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        var query = $"?tenant_id={RequireTenantId():D}&workflow_id={workflowId:D}&step={Uri.EscapeDataString(step.ToLowerInvariant())}";
        return await SendAsync(() => _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController)).GetAsync(url + query, cancellationToken), cancellationToken);
    }

    /// <summary>Saves the prompt of this workflow step.</summary>
    [HttpPut]
    [ProducesResponseType(typeof(PromptAgentPromptDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Save(
        Guid workflowId, string step, [FromBody] SavePromptAgentPromptRequest? body, CancellationToken cancellationToken)
    {
        if (Check(step) is { } bad)
            return bad;
        if (string.IsNullOrWhiteSpace(body?.Prompt))
            return BadRequest(new { error = "The prompt is empty." });
        var url = AgentUrl();
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        var payload = new
        {
            tenant_id = RequireTenantId().ToString("D"),
            workflow_id = workflowId.ToString("D"),
            step = step.ToLowerInvariant(),
            prompt = body.Prompt,
            model = string.IsNullOrWhiteSpace(body.Model) ? null : body.Model.Trim()
        };
        return await SendAsync(
            () => _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController)).PutAsJsonAsync(url, payload, cancellationToken),
            cancellationToken);
    }

    private async Task<IActionResult> SendAsync(Func<Task<HttpResponseMessage>> send, CancellationToken cancellationToken)
    {
        try
        {
            using var response = await send();
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var root = doc.RootElement;
            if (!response.IsSuccessStatusCode)
            {
                var error = root.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String
                    ? e.GetString()
                    : "The prompt could not be loaded or saved.";
                return StatusCode((int)response.StatusCode >= 500 ? StatusCodes.Status502BadGateway : StatusCodes.Status400BadRequest, new { error });
            }

            return Ok(new PromptAgentPromptDto(
                root.TryGetProperty("step", out var s) ? s.GetString() ?? "" : "",
                root.TryGetProperty("prompt", out var p) ? p.GetString() ?? "" : "",
                root.TryGetProperty("model", out var m) && m.ValueKind == JsonValueKind.String ? m.GetString() : null));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException && !cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning(ex, "Prompt agent prompt call to the agents service failed.");
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The agents service is not available right now." });
        }
    }

    private IActionResult? Check(string step) =>
        Steps.Contains(step, StringComparer.OrdinalIgnoreCase)
            ? null
            : BadRequest(new { error = "The step must be classification or ocr_to_json." });

    private string? AgentUrl()
    {
        var url = _agents.ResolveServiceUrl(AgentPath);
        return string.IsNullOrWhiteSpace(url) ? null : url;
    }

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("X-Tenant-Id header is required.");
}
