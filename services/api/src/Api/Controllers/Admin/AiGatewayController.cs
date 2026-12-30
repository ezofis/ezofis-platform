using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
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
    private readonly IOptions<AgentBuilderOptions>? _agentBuilder;
    private readonly IAgentSeriesSetup? _series;

    public AiGatewayController(IAiGatewayAdminClient client, ILogger<AiGatewayController> logger, IOptions<AgentBuilderOptions>? agentBuilder = null, IAgentSeriesSetup? series = null)
    {
        _client = client;
        _logger = logger;
        _agentBuilder = agentBuilder;
        _series = series;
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

    // ---- Master models: the model catalog, provider keys (kept encrypted by the agents service, never returned) and a connection test ----

    /// <summary>Every catalog model with its provider, capabilities, whether it has a key (never the key), and how many keys are stored encrypted.</summary>
    [HttpGet("models")]
    public async Task<IActionResult> Models(CancellationToken cancellationToken) =>
        Reply(await _client.SendAsync(HttpMethod.Get, "models", null, cancellationToken));

    /// <summary>Add a model. A key in the body is stored encrypted and is not shown again.</summary>
    [HttpPost("models")]
    public Task<IActionResult> AddModel([FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Post, "models", "added an AI gateway model", body, cancellationToken);

    /// <summary>Edit a model (name, address, capabilities, on/off). An empty or missing key keeps the saved one.</summary>
    [HttpPatch("models/{modelId}")]
    public Task<IActionResult> EditModel(string modelId, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Patch, "models/{0}", "changed an AI gateway model", body, cancellationToken, modelId);

    /// <summary>Remove a model that no customer uses.</summary>
    [HttpDelete("models/{modelId}")]
    public Task<IActionResult> RemoveModel(string modelId, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Delete, "models/{0}", "removed an AI gateway model", null, cancellationToken, modelId);

    /// <summary>The fallback order: <c>{"ids": [...]}</c>, the models in the order they are tried when a call fails.</summary>
    [HttpPut("models/order")]
    public Task<IActionResult> SetModelOrder([FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Put, "models/order", "changed the AI gateway fallback order", body, cancellationToken);

    /// <summary>Save one key for every model of a provider. Stored encrypted; the answer only says how many models now use it.</summary>
    [HttpPut("models/providers/{provider}/key")]
    public Task<IActionResult> SetProviderKey(string provider, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Put, "models/providers/{0}/key", "saved an AI gateway provider key", body, cancellationToken, provider);

    /// <summary>Encrypt every key still stored in plain text. Safe to repeat.</summary>
    [HttpPost("models/keys/encrypt")]
    public Task<IActionResult> EncryptKeys(CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Post, "models/keys/encrypt", "encrypted the AI gateway provider keys", null, cancellationToken);

    /// <summary>One tiny test call to the model with its own key. Nothing from any customer is sent; the answer says whether it worked and why not.</summary>
    [HttpPost("models/{modelId}/test")]
    public Task<IActionResult> TestModel(string modelId, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Post, "models/{0}/test", "tested an AI gateway model", null, cancellationToken, modelId);

    // ---- Our own models: models we host ourselves; staff can add, switch off, remove, save a key (stored encrypted) and test ----

    /// <summary>Every own model with its address, whether it is on, and whether it has a key (never the key).</summary>
    [HttpGet("own-models")]
    public async Task<IActionResult> OwnModels(CancellationToken cancellationToken) =>
        Reply(await _client.SendAsync(HttpMethod.Get, "own-models", null, cancellationToken));

    /// <summary>Add an own model: <c>{"name","model","api_base","api_key"}</c>. The key is stored encrypted.</summary>
    [HttpPost("own-models")]
    public Task<IActionResult> AddOwnModel([FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Post, "own-models", "added an own model", body, cancellationToken);

    /// <summary>Change an own model: on/off, key, and for added ones the model and address.</summary>
    [HttpPatch("own-models/{entryId}")]
    public Task<IActionResult> EditOwnModel(string entryId, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Patch, "own-models/{0}", "changed an own model", body, cancellationToken, entryId);

    /// <summary>Remove an own model staff added. Built-in ones are switched off instead.</summary>
    [HttpDelete("own-models/{entryId}")]
    public Task<IActionResult> RemoveOwnModel(string entryId, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Delete, "own-models/{0}", "removed an own model", null, cancellationToken, entryId);

    /// <summary>One tiny test call to the own model. Nothing from any customer is sent.</summary>
    [HttpPost("own-models/{entryId}/test")]
    public Task<IActionResult> TestOwnModel(string entryId, CancellationToken cancellationToken) =>
        SendModelChange(HttpMethod.Post, "own-models/{0}/test", "tested an own model", null, cancellationToken, entryId);

    // ---- System defaults: the model and two fallbacks of each inference point when a customer sets nothing ----

    /// <summary>Every inference point with its system default (if any), what it uses without one, and the models staff can choose.</summary>
    [HttpGet("system-defaults")]
    public async Task<IActionResult> SystemDefaults(CancellationToken cancellationToken) =>
        Reply(await _client.SendAsync(HttpMethod.Get, "system-defaults", null, cancellationToken));

    /// <summary>Set the system default of one inference point: <c>{"model_id", "fallback_model_id", "fallback2_model_id"}</c>. No model removes it.</summary>
    [HttpPut("system-defaults/{agentSlug}")]
    public Task<IActionResult> SetSystemDefault(string agentSlug, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        Write("system-defaults/{0}", "AI gateway system default", body, cancellationToken, agentSlug);

    /// <summary>Sends a change to the agents service. The body can hold a key, so it is never logged: only who did what to which model.</summary>
    private async Task<IActionResult> SendModelChange(HttpMethod method, string template, string what, JsonElement? body, CancellationToken cancellationToken, params string[] segments)
    {
        var safe = new object[segments.Length];
        for (var i = 0; i < segments.Length; i++)
        {
            if (SafeSegment(segments[i]) is not { } id) return BadSegment();
            safe[i] = id;
        }
        if (body is { ValueKind: not JsonValueKind.Object }) return BadRequest(new { error = "Send a JSON object." });

        var reply = await _client.SendAsync(method, string.Format(template, safe), body?.GetRawText() ?? (method == HttpMethod.Delete ? null : "{}"), cancellationToken);
        if (reply.Status is >= 200 and < 300)
            _logger.LogInformation("Staff {Staff} {What} {Target}", User.FindFirst("sub")?.Value ?? "unknown", what, string.Join("/", segments.Select(x => SafeSegment(x))));
        return Reply(reply);
    }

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

    // ---- Agent Builder setup for one customer (staff only; behind the Agent Builder flag) ----

    public const int MaxImportFileBytes = 25_000_000;
    private static readonly string[] ImportFields = { "rulebook", "overrides", "price_book" };

    /// <summary>The Agent Builder flag for this customer (same switch as the rest of Agent Builder). Off = the routes do not exist.</summary>
    private bool AgentBuilderOff(string tenantId) =>
        _agentBuilder is null || !_agentBuilder.Value.Enabled || !Guid.TryParse(tenantId, out var guid) || !_agentBuilder.Value.IsTenantAllowed(guid);

    /// <summary>The customer's agents (name, slug, state) for the staff console Agents tab.</summary>
    [HttpGet("tenants/{tenantId}/agent-builder/agents")]
    public async Task<IActionResult> ListTenantAgents(string tenantId, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (AgentBuilderOff(id)) return Ok(new { agents = Array.Empty<object>() });
        return Reply(await _client.SendAsync(HttpMethod.Get, $"tenants/{id}/agent-builder/agents", null, cancellationToken));
    }

    /// <summary>The models the customer added themselves in Agent Builder (no keys), for staff to verify.</summary>
    [HttpGet("tenants/{tenantId}/agent-builder/byo-models")]
    public async Task<IActionResult> ListTenantByoModels(string tenantId, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (AgentBuilderOff(id)) return Ok(new { models = Array.Empty<object>() });
        return Reply(await _client.SendAsync(HttpMethod.Get, $"tenants/{id}/agent-builder/byo-models", null, cancellationToken));
    }

    /// <summary>Install the starter agents (Document Preparation) for the customer. Safe to repeat; the answer lists installed, skipped and issues.</summary>
    [HttpPost("tenants/{tenantId}/agent-builder/starter-agents/install")]
    public async Task<IActionResult> InstallStarterAgents(string tenantId, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (AgentBuilderOff(id)) return NotFound(new { error = "agent_builder_disabled" });
        var reply = await _client.SendAsync(HttpMethod.Post, $"tenants/{id}/agent-builder/starter-agents/install", "{}", cancellationToken);
        if (reply.Status is >= 200 and < 300)
            _logger.LogInformation("Staff {Staff} installed the Agent Builder starter agents for {Target}", User.FindFirst("sub")?.Value ?? "unknown", id);
        return Reply(reply);
    }

    /// <summary>Every Agent Builder agent of the customer with the model it runs on, the models an agent can use, and the ones the customer's admins may choose from.</summary>
    [HttpGet("tenants/{tenantId}/agent-builder/agent-models")]
    public async Task<IActionResult> AgentModels(string tenantId, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (AgentBuilderOff(id)) return NotFound(new { error = "agent_builder_disabled" });
        return Reply(await _client.SendAsync(HttpMethod.Get, $"tenants/{id}/agent-builder/agent-models", null, cancellationToken));
    }

    /// <summary>Set the model of one Agent Builder agent: <c>{model_id}</c>, null = back to the model of all Agent Builder agents.</summary>
    [HttpPut("tenants/{tenantId}/agent-builder/agent-models/{agentSlug}")]
    public async Task<IActionResult> SetAgentBuilderAgentModel(string tenantId, string agentSlug, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SafeSegment(tenantId) is { } id && AgentBuilderOff(id)
            ? NotFound(new { error = "agent_builder_disabled" })
            : await Write("tenants/{0}/agent-builder/agent-models/{1}", "the model of an Agent Builder agent", body, cancellationToken, tenantId, agentSlug);

    /// <summary>Set which models the customer's admins may choose from: <c>{model_ids: [..]}</c>. An empty list means only staff can change an agent's model.</summary>
    [HttpPut("tenants/{tenantId}/agent-builder/allowed-models")]
    public async Task<IActionResult> SetAllowedAgentModels(string tenantId, [FromBody] JsonElement body, CancellationToken cancellationToken) =>
        SafeSegment(tenantId) is { } id && AgentBuilderOff(id)
            ? NotFound(new { error = "agent_builder_disabled" })
            : await Write("tenants/{0}/agent-builder/allowed-models", "the models the customer's admins may choose", body, cancellationToken, tenantId);

    /// <summary>
    /// Install an agent bundle for the customer: the agent, its tables and rule documents (from the agents service) and the number series it uses (here).
    /// Body <c>{"apply": false, "overwriteTenantEdits": false, "highestNumbers": {"NAME": 123}}</c>. A dry run (the default) changes nothing and says what
    /// each part would do; <c>apply</c> does it. Idempotent; what the customer changed is kept unless <c>overwriteTenantEdits</c>.
    /// </summary>
    [HttpPost("tenants/{tenantId}/agent-builder/bundles/{bundle}/install")]
    public async Task<IActionResult> InstallAgentBundle(string tenantId, string bundle, [FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (SafeSegment(bundle) is not { } bundleId) return BadRequest(new { error = "That bundle id is not valid." });
        if (AgentBuilderOff(id)) return NotFound(new { error = "agent_builder_disabled" });
        if (body.ValueKind != JsonValueKind.Object) return BadRequest(new { error = "Send a JSON object." });

        var apply = body.TryGetProperty("apply", out var a) && a.ValueKind == JsonValueKind.True;
        var overwrite = body.TryGetProperty("overwriteTenantEdits", out var o) && o.ValueKind == JsonValueKind.True;
        var highest = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        if (body.TryGetProperty("highestNumbers", out var h) && h.ValueKind == JsonValueKind.Object)
            foreach (var p in h.EnumerateObject())
            {
                if (p.Value.ValueKind != JsonValueKind.Number || !p.Value.TryGetInt64(out var n) || n < 0 || n > 999_999_999_999_999)
                    return BadRequest(new { error = $"highestNumbers.{p.Name} must be a whole number." });
                highest[p.Name] = n;
            }

        var sent = JsonSerializer.Serialize(new { apply, overwrite_tenant_edits = overwrite });
        using var content = new StringContent(sent, System.Text.Encoding.UTF8, "application/json");
        var reply = await _client.SendContentAsync(HttpMethod.Post, $"tenants/{id}/agent-builder/bundles/{bundleId}/install", content, 240, cancellationToken);
        if (reply.Status is < 200 or >= 300 || reply.NotConfigured)
            return Reply(reply);

        System.Text.Json.Nodes.JsonObject? result;
        try { result = System.Text.Json.Nodes.JsonNode.Parse(reply.Body) as System.Text.Json.Nodes.JsonObject; }
        catch (JsonException) { result = null; }
        if (result is null) return Reply(reply);

        var seriesResults = new System.Text.Json.Nodes.JsonArray();
        if (_series is not null && Guid.TryParse(id, out var tenantGuid) && result["number_series"] is System.Text.Json.Nodes.JsonArray wanted)
            foreach (var w in wanted.OfType<System.Text.Json.Nodes.JsonObject>())
            {
                var name = w["name"]?.GetValue<string>();
                var format = w["format"]?.GetValue<string>();
                if (string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(format)) continue;
                long? known = highest.TryGetValue(name, out var v) ? v : null;
                try
                {
                    seriesResults.Add(await _series.RunAsync(tenantGuid, new AgentSeriesWanted(name, format, w["reset"]?.GetValue<string>() ?? "none"), apply, known, cancellationToken));
                }
                catch (Exception ex) when (ex is Npgsql.NpgsqlException or InvalidOperationException or ArgumentException)
                {
                    _logger.LogWarning(ex, "Number series {Series} could not be set up for {Target}", name, id);
                    seriesResults.Add(new System.Text.Json.Nodes.JsonObject { ["name"] = name, ["state"] = "error", ["note"] = "The series could not be read or created." });
                }
            }
        result["number_series"] = seriesResults;
        if (apply)
            _logger.LogInformation("Staff {Staff} installed the agent bundle {Bundle} for {Target} (overwrite customer changes: {Overwrite})", User.FindFirst("sub")?.Value ?? "unknown", bundleId, id, overwrite);
        return new ContentResult { StatusCode = 200, Content = result.ToJsonString(), ContentType = "application/json" };
    }

    /// <summary>
    /// Import the FTL rule book, written overrides and price book for the customer (multipart: <c>rulebook</c>, <c>overrides</c>, <c>price_book</c>,
    /// <c>embedder</c>, <c>publish</c>). Each file is capped; the files are streamed to the agents and never logged.
    /// </summary>
    [HttpPost("tenants/{tenantId}/agent-builder/ftl-import")]
    [RequestSizeLimit(3 * MaxImportFileBytes + 1_000_000)]
    [RequestFormLimits(MultipartBodyLengthLimit = 3 * MaxImportFileBytes + 1_000_000)]
    public async Task<IActionResult> ImportFtl(string tenantId, CancellationToken cancellationToken)
    {
        if (SafeSegment(tenantId) is not { } id) return BadSegment();
        if (AgentBuilderOff(id)) return NotFound(new { error = "agent_builder_disabled" });
        if (!Request.HasFormContentType) return BadRequest(new { error = "Send a multipart form." });

        var form = await Request.ReadFormAsync(cancellationToken);
        using var content = new MultipartFormDataContent();
        var count = 0;
        foreach (var field in ImportFields)
        {
            var file = form.Files.GetFile(field);
            if (file is null || file.Length == 0) continue;
            if (file.Length > MaxImportFileBytes)
                return StatusCode(StatusCodes.Status413PayloadTooLarge, new { error = "file_too_large", field, maxBytes = MaxImportFileBytes });
            content.Add(new StreamContent(file.OpenReadStream()), field, Path.GetFileName(file.FileName));
            count++;
        }
        if (count == 0) return BadRequest(new { error = "Choose at least one file." });
        var embedder = form["embedder"].ToString();
        content.Add(new StringContent(embedder is "configured" or "fake" or "none" ? embedder : "configured"), "embedder");
        content.Add(new StringContent(string.Equals(form["publish"].ToString(), "false", StringComparison.OrdinalIgnoreCase) ? "false" : "true"), "publish");

        var reply = await _client.SendContentAsync(HttpMethod.Post, $"tenants/{id}/agent-builder/ftl-import", content, 240, cancellationToken);
        if (reply.Status is >= 200 and < 300)
            _logger.LogInformation("Staff {Staff} imported {Count} FTL file(s) for {Target}", User.FindFirst("sub")?.Value ?? "unknown", count, id);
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
