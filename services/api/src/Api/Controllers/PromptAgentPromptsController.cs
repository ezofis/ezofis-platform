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
    /// <summary>A step that keeps its own prompt in the workflow: nothing is loaded or saved here, only read, changed or checked.</summary>
    private const string OwnPrompt = "own";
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

    public sealed record PromptAgentPromptTextDto(string Text, int Chars);

    public sealed record ImprovePromptAgentPromptRequest(string? Prompt, string? Request);

    public sealed record PromptAgentFormatRequest(string? Prompt);

    /// <summary><c>Kind</c> is json or text; <c>Source</c> is sample (written in the prompt) or ai.</summary>
    public sealed record PromptAgentFormatDto(string Kind, JsonElement Fields, string Source);

    /// <summary>What a test run answered. <c>Status</c> SUCCEEDED takes the Success route, anything else the Failure route.</summary>
    public sealed record PromptAgentTryDto(string Status, string? Error, JsonElement? Json, string? Text, int Ms);

    /// <summary>A test run reads the file (OCR) and may ask the model twice.</summary>
    private static readonly TimeSpan TryTimeout = TimeSpan.FromSeconds(200);

    private const long MaxFileBytes = 20 * 1024 * 1024;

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

    private Task<IActionResult> SendAsync(Func<Task<HttpResponseMessage>> send, CancellationToken cancellationToken) =>
        SendAsync(send, root => new PromptAgentPromptDto(
            root.TryGetProperty("step", out var s) ? s.GetString() ?? "" : "",
            root.TryGetProperty("prompt", out var p) ? p.GetString() ?? "" : "",
            root.TryGetProperty("model", out var m) && m.ValueKind == JsonValueKind.String ? m.GetString() : null),
            "The prompt could not be loaded or saved.", cancellationToken);

    private async Task<IActionResult> SendAsync(
        Func<Task<HttpResponseMessage>> send, Func<JsonElement, object> map, string failed, CancellationToken cancellationToken)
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
                    : failed;
                return StatusCode((int)response.StatusCode >= 500 ? StatusCodes.Status502BadGateway : StatusCodes.Status400BadRequest, new { error });
            }

            return Ok(map(root));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException && !cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning(ex, "Prompt agent prompt call to the agents service failed.");
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The agents service is not available right now." });
        }
    }

    /// <summary>Reads the text of a prompt file (text, Word, PDF or image) so it can be shown in the prompt box. Nothing is saved.</summary>
    [HttpPost("from-file")]
    [RequestSizeLimit(MaxFileBytes + 1024 * 1024)]
    [ProducesResponseType(typeof(PromptAgentPromptTextDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> FromFile(Guid workflowId, string step, IFormFile? file, CancellationToken cancellationToken)
    {
        if (Check(step, ownPrompt: true) is { } bad)
            return bad;
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "Choose a file." });
        if (file.Length > MaxFileBytes)
            return BadRequest(new { error = "The file is too big (20 MB at most)." });
        var url = AgentUrl("/from-file");
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        return await SendAsync(
            async () =>
            {
                using var form = new MultipartFormDataContent();
                var content = new StreamContent(file.OpenReadStream());
                if (!string.IsNullOrWhiteSpace(file.ContentType))
                    content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(file.ContentType);
                form.Add(content, "file", Path.GetFileName(file.FileName));
                return await _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController)).PostAsync(url, form, cancellationToken);
            },
            root => new PromptAgentPromptTextDto(
                root.TryGetProperty("text", out var t) ? t.GetString() ?? "" : "",
                root.TryGetProperty("chars", out var c) && c.TryGetInt32(out var n) ? n : 0),
            "The text of the file could not be read.",
            cancellationToken);
    }

    /// <summary>Asks EZOFIS AI to change the prompt as requested and returns the new text. Nothing is saved.</summary>
    [HttpPost("improve")]
    [ProducesResponseType(typeof(PromptAgentPromptDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Improve(
        Guid workflowId, string step, [FromBody] ImprovePromptAgentPromptRequest? body, CancellationToken cancellationToken)
    {
        if (Check(step, ownPrompt: true) is { } bad)
            return bad;
        if (string.IsNullOrWhiteSpace(body?.Request))
            return BadRequest(new { error = "Say what to change." });
        var url = AgentUrl("/improve");
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        var payload = new { prompt = body.Prompt ?? "", request = body.Request.Trim(), step = step.ToLowerInvariant() };
        return await SendAsync(
            () => _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController)).PostAsJsonAsync(url, payload, cancellationToken),
            root => new PromptAgentPromptDto(
                step.ToLowerInvariant(),
                root.TryGetProperty("prompt", out var p) ? p.GetString() ?? "" : "",
                null),
            "EZOFIS AI could not change the prompt.",
            cancellationToken);
    }

    /// <summary>
    /// The answer format for a prompt: from the JSON sample written in it, else worked out by EZOFIS AI. The user checks it before it is
    /// saved with the workflow. Nothing is saved here.
    /// </summary>
    [HttpPost("format")]
    [ProducesResponseType(typeof(PromptAgentFormatDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Format(
        Guid workflowId, string step, [FromBody] PromptAgentFormatRequest? body, CancellationToken cancellationToken)
    {
        if (Check(step, ownPrompt: true) is { } bad)
            return bad;
        if (string.IsNullOrWhiteSpace(body?.Prompt))
            return BadRequest(new { error = "The prompt is empty." });
        var url = AgentUrl("/format");
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        return await SendAsync(
            () => _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController)).PostAsJsonAsync(url, new { prompt = body.Prompt }, cancellationToken),
            root => new PromptAgentFormatDto(
                root.TryGetProperty("kind", out var k) ? k.GetString() ?? "json" : "json",
                root.TryGetProperty("fields", out var f) ? f.Clone() : JsonSerializer.SerializeToElement(Array.Empty<object>()),
                root.TryGetProperty("source", out var s) ? s.GetString() ?? "ai" : "ai"),
            "EZOFIS AI could not work out the answer format.",
            cancellationToken);
    }

    /// <summary>
    /// Runs a step's own prompt on an uploaded sample and returns the answer, so it can be checked before publishing. Nothing is saved
    /// and no request is touched. <c>settings</c> is the step's <c>promptAgent</c> JSON as it is on screen.
    /// </summary>
    [HttpPost("try")]
    [RequestSizeLimit(MaxFileBytes + 1024 * 1024)]
    [ProducesResponseType(typeof(PromptAgentTryDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Try(
        Guid workflowId, string step, [FromForm] string? settings, IFormFile? file, CancellationToken cancellationToken)
    {
        if (!string.Equals(step, OwnPrompt, StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { error = "Only a step with its own prompt can be tested." });
        if (string.IsNullOrWhiteSpace(settings))
            return BadRequest(new { error = "The prompt is empty." });
        if (file is { Length: > MaxFileBytes })
            return BadRequest(new { error = "The file is too big (20 MB at most)." });
        var url = AgentUrl("/try");
        if (url == null)
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "The agents service is not configured." });

        var tenantId = RequireTenantId();
        return await SendAsync(
            async () =>
            {
                using var form = new MultipartFormDataContent
                {
                    { new StringContent(tenantId.ToString("D")), "tenant_id" },
                    { new StringContent(workflowId.ToString("D")), "workflow_id" },
                    { new StringContent(settings), "settings" }
                };
                if (file != null)
                {
                    var content = new StreamContent(file.OpenReadStream());
                    if (!string.IsNullOrWhiteSpace(file.ContentType))
                        content.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse(file.ContentType);
                    form.Add(content, "file", Path.GetFileName(file.FileName));
                }

                var client = _httpClientFactory.CreateClient(nameof(PromptAgentPromptsController));
                client.Timeout = TryTimeout;
                return await client.PostAsync(url, form, cancellationToken);
            },
            root => new PromptAgentTryDto(
                root.TryGetProperty("status", out var s) ? s.GetString() ?? "FAILED" : "FAILED",
                root.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null,
                root.TryGetProperty("json", out var j) && j.ValueKind != JsonValueKind.Null ? j.Clone() : null,
                root.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null,
                root.TryGetProperty("ms", out var m) && m.TryGetInt32(out var ms) ? ms : 0),
            "The test run failed.",
            cancellationToken);
    }

    private IActionResult? Check(string step, bool ownPrompt = false) =>
        Steps.Contains(step, StringComparer.OrdinalIgnoreCase) || (ownPrompt && string.Equals(step, OwnPrompt, StringComparison.OrdinalIgnoreCase))
            ? null
            : BadRequest(new { error = "The step must be classification or ocr_to_json." });

    private string? AgentUrl(string suffix = "")
    {
        var url = _agents.ResolveServiceUrl(AgentPath + suffix);
        return string.IsNullOrWhiteSpace(url) ? null : url;
    }

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("X-Tenant-Id header is required.");
}
