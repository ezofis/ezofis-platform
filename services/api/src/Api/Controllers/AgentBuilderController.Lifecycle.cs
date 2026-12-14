using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;

namespace SaaSApp.Api.Controllers;

// Agents module, slice A0 (contracts/agent-builder/lifecycle-api.md): the lifecycle of an agent (create, import, export, rename, archive,
// restore, delete), the list with last run and review rate, and the tenant-facing templates. The agents service owns every rule and writes the
// audit rows; this controller checks the flag, tenant and the route's action (AgentBuilderLifecycleRoutes) and, for archive and delete, whether
// workflows still use the agent. Answers are passed through unchanged (snake_case).
public sealed partial class AgentBuilderController
{
    private const int OverviewQueryMax = 100;
    private static readonly string[] OverviewFilters = { "all", "live", "draft", "needs_attention", "archived" };

    public sealed record CreateAgentRequest(string? Name, string? Purpose, List<string>? Accepts, string? Kind = null);
    public sealed record ImportAgentRequest(JsonElement? Definition, string? Format);
    public sealed record UpdateAgentRequest(string? Name, string? Purpose);
    public sealed record ArchiveAgentRequest([property: JsonPropertyName("confirm_in_use")] bool? ConfirmInUse);
    public sealed record InstallTemplateRequest(string? Name, string? Slug);

    /// <summary>One row per agent for the list page: status, changes waiting, last run, review rate of the last 30 days (computed by the agents service).</summary>
    [HttpGet("agents/overview")]
    public Task<IActionResult> AgentsOverview([FromQuery] string? filter, [FromQuery] string? q, CancellationToken cancellationToken)
    {
        var f = string.IsNullOrWhiteSpace(filter) ? "all" : filter.Trim().ToLowerInvariant();
        if (!OverviewFilters.Contains(f))
            return Task.FromResult<IActionResult>(StatusCode(422, new { error = "invalid", issues = new[] { new { path = "filter", message = "Use all, live, draft, needs_attention or archived." } } }));
        var text = (q ?? string.Empty).Trim();
        if (text.Length > OverviewQueryMax)
            text = text[..OverviewQueryMax];
        return Proxy(AgentBuilderLifecycleRoutes.AgentsOverview, HttpMethod.Get, $"agent-overview?filter={f}&q={Uri.EscapeDataString(text)}", null, "agents.overview", null, null, cancellationToken);
    }

    /// <summary>
    /// Gap G-02: one agent by slug, without section text: its list row (status, runs, review rate), head and live versions, the head's ETag, the
    /// save mode (draft or live) and <c>used_by.count</c> (workflows with an agent step on it; null when it could not be read).
    /// </summary>
    [HttpGet("agents/{slug}")]
    public async Task<IActionResult> AgentGet(string slug, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderLifecycleRoutes.AgentsOverview, cancellationToken);
        if (denied != null)
            return denied;
        var reply = await Send(caller!, HttpMethod.Get, $"agent-overview/{slug}", null, cancellationToken);
        if (!reply.Ok)
            return Reply(reply);
        try
        {
            if (JsonNode.Parse(reply.Body) is not JsonObject root)
                throw new JsonException("not an object");
            var usedBy = await UsedByAsync(slug, cancellationToken);
            root["used_by"] = usedBy == null ? null : new JsonObject { ["count"] = usedBy["count"]?.DeepClone() };
            return new ContentResult { StatusCode = reply.Status, ContentType = "application/json", Content = root.ToJsonString() };
        }
        catch (JsonException)
        {
            _logger.LogWarning("Agent Builder: unexpected answer shape on agents.get");
            return StatusCode(503, new { error = "agents_unavailable" });
        }
    }

    public sealed record DefinitionPutRequest(JsonElement? Definition, string? Format, string? Etag, string? Note, bool? Adopt = null);

    /// <summary>
    /// Gap G-06: save a whole definition (YAML or JSON text, or a JSON object) as the agent's next version: the import's checks, the head's ETag
    /// (<c>If-Match</c> or body <c>etag</c>; 409 <c>stale_etag</c>), then a draft with the evaluation gate on or live at once with it off.
    /// <c>adopt</c>: a file made for another agent is saved into this one, which keeps its id and name ("Import a new version").
    /// <c>?check=true</c>: says what the save would change and what is wrong, stores nothing, needs no ETag.
    /// </summary>
    [HttpPut("agents/{slug}/definition")]
    public async Task<IActionResult> AgentDefinitionPut(string slug, [FromBody] DefinitionPutRequest? request, CancellationToken cancellationToken, [FromQuery] bool check = false)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        if (request?.Definition is not { } definition || definition.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return BadRequest(new { error = "definition_required" });
        var etag = ReadEtag(request.Etag);
        if (etag == null && !check)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header or the body field etag)." });
        var body = new JsonObject { ["definition"] = JsonNode.Parse(definition.GetRawText()) };
        if (etag != null)
            body["etag"] = etag;
        if (!string.IsNullOrWhiteSpace(request.Format))
            body["format"] = request.Format.Trim().ToLowerInvariant();
        if (!string.IsNullOrWhiteSpace(request.Note))
            body["note"] = request.Note;
        if (request.Adopt == true)
            body["adopt"] = true;
        var reply = await Send(caller!, HttpMethod.Put, check ? $"agents/{slug}/definition?check=true" : $"agents/{slug}/definition", body.ToJsonString(), cancellationToken);
        if (!check)
            Audit("agents.definition.save", caller!, $"agent={slug} status={reply.Status}");
        return Reply(reply);
    }

    /// <summary>A blank agent as a draft. Nothing is live.</summary>
    [HttpPost("agents")]
    public Task<IActionResult> AgentCreate([FromBody] CreateAgentRequest? request, CancellationToken cancellationToken)
    {
        if (request == null)
            return Task.FromResult<IActionResult>(BadRequest(new { error = "body_required" }));
        var body = new JsonObject { ["name"] = request.Name, ["purpose"] = request.Purpose ?? string.Empty };
        if (request.Accepts != null)
            body["accepts"] = new JsonArray(request.Accepts.Select(a => (JsonNode?)JsonValue.Create(a)).ToArray());
        if (!string.IsNullOrEmpty(request.Kind))
            body["kind"] = request.Kind;
        return Proxy(AgentBuilderLifecycleRoutes.AgentsCreate, HttpMethod.Post, "agents", body.ToJsonString(), "agents.create", null, null, cancellationToken);
    }

    /// <summary>Check a definition (<c>?check=true</c>, stores nothing) or create a draft from it. Never adds a version to an existing agent.</summary>
    [HttpPost("agents/import")]
    public Task<IActionResult> AgentImport([FromBody] ImportAgentRequest? request, [FromQuery] bool check, CancellationToken cancellationToken)
    {
        if (request?.Definition is not { } definition || definition.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return Task.FromResult<IActionResult>(BadRequest(new { error = "definition_required" }));
        var body = new JsonObject { ["definition"] = JsonNode.Parse(definition.GetRawText()) };
        if (!string.IsNullOrWhiteSpace(request.Format))
            body["format"] = request.Format.Trim().ToLowerInvariant();
        return Proxy(AgentBuilderLifecycleRoutes.AgentsImport, HttpMethod.Post, check ? "agent-import?check=true" : "agent-import", body.ToJsonString(),
            check ? "agents.import.check" : "agents.import", null, null, cancellationToken);
    }

    /// <summary>A version's definition as YAML or JSON text for download (default: the newest version, YAML).</summary>
    [HttpGet("agents/{slug}/definition")]
    public Task<IActionResult> AgentExport(string slug, [FromQuery] int? version, [FromQuery] string? format, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return Task.FromResult<IActionResult>(NotFound());
        var f = string.IsNullOrWhiteSpace(format) ? "yaml" : format.Trim().ToLowerInvariant();
        var formatOk = f == "yaml" || f == "json";
        if (!formatOk || version < 1)
            return Task.FromResult<IActionResult>(StatusCode(422, new { error = "invalid", issues = new[] { new { path = formatOk ? "version" : "format", message = "Use yaml or json, and a version number of 1 or more." } } }));
        var path = $"agents/{slug}/definition?format={f}" + (version != null ? $"&version={version}" : string.Empty);
        return Proxy(AgentBuilderLifecycleRoutes.AgentsExport, HttpMethod.Get, path, null, "agents.export", slug, null, cancellationToken);
    }

    /// <summary>Rename an agent or change its purpose. Versions keep the text they were saved with.</summary>
    [HttpPatch("agents/{slug}")]
    public Task<IActionResult> AgentUpdate(string slug, [FromBody] UpdateAgentRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return Task.FromResult<IActionResult>(NotFound());
        if (request == null)
            return Task.FromResult<IActionResult>(BadRequest(new { error = "body_required" }));
        var body = new JsonObject();
        if (request.Name != null)
            body["name"] = request.Name;
        if (request.Purpose != null)
            body["purpose"] = request.Purpose;
        return Proxy(AgentBuilderLifecycleRoutes.AgentsUpdate, HttpMethod.Patch, $"agents/{slug}", body.ToJsonString(), "agents.update", slug, null, cancellationToken);
    }

    /// <summary>Archive: the agent refuses new runs. Workflows that use it block the archive unless the caller confirms (<c>confirm_in_use</c>).</summary>
    [HttpPost("agents/{slug}/archive")]
    public async Task<IActionResult> AgentArchive(string slug, [FromBody] ArchiveAgentRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderLifecycleRoutes.AgentsArchive, cancellationToken);
        if (denied != null)
            return denied;
        if (request?.ConfirmInUse != true && await InUseAsync(slug, cancellationToken) is { } inUse)
            return inUse;
        var reply = await Send(caller!, HttpMethod.Post, $"agents/{slug}/archive", null, cancellationToken);
        Audit("agents.archive", caller!, $"target={slug} confirmed={request?.ConfirmInUse == true} status={reply.Status}");
        return Reply(reply);
    }

    [HttpPost("agents/{slug}/restore")]
    public Task<IActionResult> AgentRestore(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? Task.FromResult<IActionResult>(NotFound())
            : Proxy(AgentBuilderLifecycleRoutes.AgentsArchive, HttpMethod.Post, $"agents/{slug}/restore", null, "agents.restore", slug, null, cancellationToken);

    /// <summary>Delete an agent that was never live and has no runs. Anything with history is archived instead (the agents service says so).</summary>
    [HttpDelete("agents/{slug}")]
    public async Task<IActionResult> AgentDelete(string slug, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderLifecycleRoutes.AgentsDelete, cancellationToken);
        if (denied != null)
            return denied;
        if (await InUseAsync(slug, cancellationToken) is { } inUse)
            return inUse;
        var reply = await Send(caller!, HttpMethod.Delete, $"agents/{slug}", null, cancellationToken);
        Audit("agents.delete", caller!, $"target={slug} status={reply.Status}");
        return Reply(reply);
    }

    /// <summary>409 <c>in_use</c> when workflows use the agent; null when none do (or the count could not be read, as for the draft view).</summary>
    private async Task<IActionResult?> InUseAsync(string slug, CancellationToken cancellationToken)
    {
        var usedBy = await UsedByAsync(slug, cancellationToken);
        var count = usedBy?["count"]?.GetValue<int>() ?? 0;
        return count > 0
            ? StatusCode(409, new { error = "in_use", detail = "Workflows still use this agent.", used_by = new { count } })
            : null;
    }

    // ------------------------------------------------------------------------------------------------ templates

    [HttpGet("templates")]
    public Task<IActionResult> TemplatesListGet(CancellationToken cancellationToken) =>
        Proxy(AgentBuilderLifecycleRoutes.TemplatesList, HttpMethod.Get, "templates", null, "templates.list", null, null, cancellationToken);

    [HttpGet("templates/{id}")]
    public Task<IActionResult> TemplateGet(string id, CancellationToken cancellationToken) =>
        !IsSlug(id) ? Task.FromResult<IActionResult>(NotFound())
            : Proxy(AgentBuilderLifecycleRoutes.TemplatesList, HttpMethod.Get, $"templates/{id}", null, "templates.get", id, null, cancellationToken);

    /// <summary>A draft copy of the template, owned by the tenant. Never overwrites: a taken name is 409 <c>slug_exists</c> with a free suggestion.</summary>
    [HttpPost("templates/{id}/install")]
    public Task<IActionResult> TemplateInstall(string id, [FromBody] InstallTemplateRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(id))
            return Task.FromResult<IActionResult>(NotFound());
        var body = new JsonObject();
        if (!string.IsNullOrWhiteSpace(request?.Name))
            body["name"] = request!.Name;
        if (!string.IsNullOrWhiteSpace(request?.Slug))
            body["slug"] = request!.Slug;
        return Proxy(AgentBuilderLifecycleRoutes.TemplatesInstall, HttpMethod.Post, $"templates/{id}/install", body.ToJsonString(), "templates.install", id, null, cancellationToken);
    }
}
