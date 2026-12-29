using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.ChatForms;
using SaaSApp.BlobStorage;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.AgentUse;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Agent Builder API for the web (contract 4.3, <c>contracts/agent-builder/dotnet-endpoints.md</c>). The browser never talks to the
/// agents service: this controller checks the flag, the tenant allow-list and the caller's Agent Builder action for the route
/// (<c>AgentBuilder:RouteActions</c>, role data via <see cref="IAgentBuilderAuthorizer"/>), then calls the agents with
/// <see cref="IAgentBuilderClient"/>. Actor headers are computed server-side; nothing the client sends reaches the agents as an identity.
/// </summary>
[ApiController]
[Route("api/agent-builder")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed partial class AgentBuilderController : ControllerBase
{
    public const int MaxTestFiles = 25;
    public const long MaxTestFileBytes = 50L * 1024 * 1024;
    public const string TestFilesFolder = "agent-test";

    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    private readonly IAgentBuilderClient _client;
    private readonly IAgentBuilderAuthorizer _authorizer;
    private readonly IOptions<AgentBuilderOptions> _options;
    private readonly ITenantProvider _tenant;
    private readonly IEzofisBlobStorageService _blobs;
    private readonly IServiceProvider _services;
    private readonly ILogger<AgentBuilderController> _logger;

    public AgentBuilderController(
        IAgentBuilderClient client,
        IAgentBuilderAuthorizer authorizer,
        IOptions<AgentBuilderOptions> options,
        ITenantProvider tenant,
        IEzofisBlobStorageService blobs,
        IServiceProvider services,
        ILogger<AgentBuilderController> logger)
    {
        _client = client;
        _authorizer = authorizer;
        _options = options;
        _tenant = tenant;
        _blobs = blobs;
        _services = services;
        _logger = logger;
    }

    // ------------------------------------------------------------------------------------------------ status

    /// <summary>Always 200 for a signed-in user: whether the feature is on for this tenant and which actions the caller holds.</summary>
    [HttpGet("status")]
    public async Task<IActionResult> Status(CancellationToken cancellationToken)
    {
        var opts = _options.Value;
        var tid = TokenTenant();
        var allowed = opts.Enabled && tid != null && opts.IsTenantAllowed(tid.Value) && !TenantMismatch(tid);
        IReadOnlyList<string> permissions = [];
        if (allowed)
        {
            var perms = await _authorizer.GetPermissionsAsync(cancellationToken);
            permissions = AgentActions.All.Where(perms.Has).ToList();
        }

        var on = allowed && permissions.Contains(AgentActions.View);
        return Ok(new
        {
            enabled = opts.Enabled,
            tenantAllowed = tid != null && opts.IsTenantAllowed(tid.Value),
            features = new { agentNode = on, testRun = on && permissions.Contains(AgentActions.Create), rerun = on && permissions.Contains(AgentActions.Edit), agentsModule = on },
            permissions,
        });
    }

    // ------------------------------------------------------------------------------------------------ catalog

    [HttpGet("agents")]
    public Task<IActionResult> ListAgents([FromQuery] string? status, CancellationToken cancellationToken) =>
        Proxy(AgentBuilderRoutes.AgentsList, HttpMethod.Get,
            "agents?status=" + Uri.EscapeDataString(string.IsNullOrWhiteSpace(status) ? "published" : status.Trim()),
            null, "agents.list", null, MapAgentsList, cancellationToken);

    [HttpGet("agents/{slug}/versions")]
    public async Task<IActionResult> Versions(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.AgentVersions, HttpMethod.Get, $"agents/{slug}/versions", null, "agents.versions", slug, MapVersions, cancellationToken);

    [HttpGet("agent-versions/{id}/summary")]
    public async Task<IActionResult> VersionSummary(string id, CancellationToken cancellationToken) =>
        !Guid.TryParse(id, out var gid) ? NotFound()
            : await Proxy(AgentBuilderRoutes.VersionSummary, HttpMethod.Get, $"agent-versions/{gid:D}/summary", null, "versions.summary", gid.ToString("D"),
                body => new JsonObject { ["summary"] = JsonNode.Parse(body) }, cancellationToken);

    // ------------------------------------------------------------------------------------------------ test runs

    /// <summary>Upload sample files for a test run into <c>agent-test/yyyy/MM/dd/{guid}_{name}</c> of the tenant container.</summary>
    [HttpPost("test-files")]
    [RequestSizeLimit(MaxTestFiles * MaxTestFileBytes + 1_000_000)]
    [RequestFormLimits(MultipartBodyLengthLimit = MaxTestFiles * MaxTestFileBytes + 1_000_000)]
    public async Task<IActionResult> UploadTestFiles([FromForm] List<IFormFile> files, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.TestFiles, cancellationToken);
        if (denied != null)
            return denied;
        if (files.Count == 0)
            return BadRequest(new { error = "no_files" });
        if (files.Count > MaxTestFiles)
            return BadRequest(new { error = "too_many_files", max = MaxTestFiles });
        if (files.Any(f => f.Length > MaxTestFileBytes))
            return StatusCode(StatusCodes.Status413PayloadTooLarge, new { error = "file_too_large", maxBytes = MaxTestFileBytes });
        if (!_blobs.IsConfigured)
            return StatusCode(503, new { error = "storage_unavailable" });

        var saved = new List<object>();
        foreach (var file in files)
        {
            var path = BuildTestFilePath(file.FileName, DateTime.UtcNow);
            await using var stream = file.OpenReadStream();
            await _blobs.GetBlobClient(caller!.TenantId, path).UploadAsync(stream, overwrite: true, cancellationToken);
            saved.Add(new { name = Path.GetFileName(file.FileName), blobPath = path, size = file.Length });
        }

        Audit("test-files", caller!, $"count={files.Count}");
        return Ok(new { files = saved });
    }

    public sealed record TestRunSource(string? Kind, List<string>? BlobPaths, string? WorkflowId, string? InstanceId, string? ActivityId = null);
    public sealed record TestRunOverrides(string? NodeNote, Dictionary<string, string>? ValidatorSeverity, string? Ocr = null);
    /// <summary>
    /// <c>Message</c> is a typed message for the agent (run panel). <c>AgentNode</c> is the node as the builder has it open, used only to resolve a
    /// ticket's inputs (<c>ticket_readonly</c>) so unsaved field mappings can be tried; it is never stored.
    /// </summary>
    public sealed record TestRunRequest(string? AgentSlug, string? VersionId, TestRunSource? Source, TestRunOverrides? Overrides, Dictionary<string, JsonElement>? Fields, string? Message = null, AgentNodeSettings? AgentNode = null);

    private const int MaxTestMessageChars = 20_000;

    /// <summary>Start a test run (async, source "test"). Never writes to a ticket, the form, the projection or the history.</summary>
    [HttpPost("test-runs")]
    public async Task<IActionResult> StartTestRun([FromBody] TestRunRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.TestRuns, cancellationToken);
        if (denied != null)
            return denied;

        if (string.IsNullOrWhiteSpace(request.AgentSlug) || !IsSlug(request.AgentSlug))
            return BadRequest(new { error = "agent_required" });
        if (request.VersionId != null && !Guid.TryParse(request.VersionId, out _))
            return BadRequest(new { error = "invalid_version_id" });

        var kind = request.Source?.Kind;
        if (kind is not ("sample_files" or "message" or "ticket_readonly"))
            return BadRequest(new { error = "invalid_source" });
        var message = request.Message?.Trim();
        if (message is { Length: > MaxTestMessageChars })
            return BadRequest(new { error = "message_too_long", max = MaxTestMessageChars });

        JsonObject inputs;
        List<string> paths = [];
        string[] sourceFiles = [];
        if (kind == "ticket_readonly")
        {
            var (ticketInputs, ticketError) = await ResolveTicketInputsAsync(caller!, request, cancellationToken);
            if (ticketError != null)
                return ticketError;
            inputs = ticketInputs!;
        }
        else
        {
            paths = request.Source?.BlobPaths ?? [];
            if (paths.Count > MaxTestFiles)
                return BadRequest(new { error = "blob_paths_required", max = MaxTestFiles });
            if (paths.Count == 0 && string.IsNullOrEmpty(message))
                return BadRequest(new { error = "blob_paths_required", max = MaxTestFiles });
            // Only files uploaded through test-files: a test run can never read another document of the tenant.
            if (paths.Any(p => !IsTestFilePath(p)))
                return BadRequest(new { error = "invalid_blob_path" });
            sourceFiles = paths.Select(p => Path.GetFileName(p)[(Path.GetFileName(p).IndexOf('_') + 1)..]).ToArray();
            inputs = new JsonObject
            {
                ["files"] = new JsonArray(paths.Select(p => (JsonNode)new JsonObject
                {
                    ["name"] = Path.GetFileName(p)[(Path.GetFileName(p).IndexOf('_') + 1)..],
                    ["blob_path"] = p,
                }).ToArray()),
            };
        }

        if (!string.IsNullOrEmpty(message))
            inputs["message"] = message;
        if (request.Fields is { Count: > 0 })
            inputs["fields"] = JsonSerializer.SerializeToNode(request.Fields, Web);

        var body = new JsonObject
        {
            ["inputs"] = inputs,
            ["mode"] = "async",
            ["idempotency_key"] = "test:" + Guid.NewGuid().ToString("N"),
            ["correlation_id"] = caller!.CorrelationId,
            ["source"] = new JsonObject { ["kind"] = "test" },
        };
        if (request.VersionId != null)
            body["version_id"] = request.VersionId;
        else
            body["agent"] = request.AgentSlug;
        var overrides = new JsonObject();
        if (!string.IsNullOrWhiteSpace(request.Overrides?.NodeNote))
            overrides["node_note"] = request.Overrides!.NodeNote;
        if (AgentOcrModes.IsOff(request.Overrides?.Ocr))
            overrides["ocr"] = AgentOcrModes.Off;
        if (request.Overrides?.ValidatorSeverity is { Count: > 0 } severity)
        {
            if (severity.Values.Any(v => v is not ("error" or "warn")))
                return BadRequest(new { error = "invalid_validator_severity" });
            overrides["validator_severity"] = JsonSerializer.SerializeToNode(severity, Web);
        }
        if (overrides.Count > 0)
            body["overrides"] = overrides;

        var reply = await Send(caller, HttpMethod.Post, "agent-runs", body.ToJsonString(), cancellationToken);
        if (!reply.Ok)
            return Reply(reply);

        var accepted = JsonNode.Parse(reply.Body)?.AsObject();
        var runId = accepted?["run_id"]?.GetValue<string>() ?? string.Empty;
        var version = await ResolveVersionNumberAsync(caller, request.AgentSlug, request.VersionId, cancellationToken);
        Audit("test-runs", caller, $"agent={request.AgentSlug} run={runId} kind={kind} files={paths.Count}");
        return Ok(new
        {
            runId,
            status = accepted?["status"]?.GetValue<string>() ?? "running",
            mode = accepted?["mode"]?.GetValue<string>() ?? "async",
            agent = request.AgentSlug,
            version,
            startedAt = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
            writesToTicket = false,
            source = new { kind, files = sourceFiles },
            location = $"/api/agent-builder/runs/{runId}",
        });
    }

    [HttpGet("runs/{id}")]
    public async Task<IActionResult> GetRun(string id, [FromQuery] string? detail, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(id, out var gid))
            return NotFound();
        var mode = string.IsNullOrWhiteSpace(detail) ? "summary" : detail.Trim().ToLowerInvariant();
        if (mode is not ("summary" or "full"))
            return StatusCode(422, new { error = "invalid_detail" });
        // detail=full shows prompts: it needs the stricter action set of its own route key.
        var routeKey = mode == "full" ? AgentBuilderRoutes.RunGetFull : AgentBuilderRoutes.RunGet;
        var (caller, denied) = await Gate(routeKey, cancellationToken);
        if (denied != null)
            return denied;
        var reply = await Send(caller!, HttpMethod.Get, $"agent-runs/{gid:D}?detail={mode}", null, cancellationToken);
        // Decision D11: model, tokens, cost, run id and the raw trace leave the API only for an Admin or EZOFIS staff. Everyone else
        // gets the plain-language record. An answer that cannot be filtered is not passed on.
        if (!reply.Ok || AgentRunVisibility.CanSeeInternals(caller!))
            return Reply(reply);
        try
        {
            return StatusCode(reply.Status, AgentRunVisibility.RunRecordForViewer(JsonNode.Parse(reply.Body)));
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            _logger.LogWarning("Agent Builder: unexpected answer shape on runs.get");
            return StatusCode(503, new { error = "agents_unavailable" });
        }
    }

    // ------------------------------------------------------------------------------------------------ publish / rollback

    public sealed record PublishRequest(string? EvaluationId);

    /// <summary>Publish a draft version. Needs the <c>publish</c> route's action (default edit); the agents' evaluation gate decides (409 publish_gate_failed).</summary>
    [HttpPost("agent-versions/{id}/publish")]
    public async Task<IActionResult> Publish(string id, [FromBody] PublishRequest? request, CancellationToken cancellationToken)
    {
        if (!Guid.TryParse(id, out var gid))
            return NotFound();
        if (request?.EvaluationId != null && !Guid.TryParse(request.EvaluationId, out _))
            return BadRequest(new { error = "invalid_evaluation_id" });
        var body = new JsonObject();
        if (request?.EvaluationId != null)
            body["evaluation_id"] = request.EvaluationId;
        // Gap G-13: If-Match pins the publish to the content the person was shown; the agents answer 409 stale_etag when the head changed.
        Dictionary<string, string>? headers = null;
        if (!string.IsNullOrWhiteSpace(Request.Headers["If-Match"].FirstOrDefault()))
        {
            var etag = ReadEtag(null);
            if (etag == null)
                return StatusCode(422, new { error = "invalid", issues = new[] { new { path = "If-Match", message = "Send the ETag you read (v<number>-<hex>), or no If-Match." } } });
            headers = new Dictionary<string, string> { ["If-Match"] = etag };
        }
        return await Proxy(AgentBuilderRoutes.Publish, HttpMethod.Post, $"agent-versions/{gid:D}/publish", body.ToJsonString(), "publish", gid.ToString("D"), null, cancellationToken, headers);
    }

    public sealed record RollbackRequest(int? Version);

    [HttpPost("agents/{slug}/rollback")]
    public async Task<IActionResult> Rollback(string slug, [FromBody] RollbackRequest request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        if (request?.Version is null or < 1)
            return BadRequest(new { error = "version_required" });
        return await Proxy(AgentBuilderRoutes.Rollback, HttpMethod.Post, $"agents/{slug}/rollback",
            new JsonObject { ["version"] = request.Version }.ToJsonString(), "rollback", $"{slug}@{request.Version}", null, cancellationToken);
    }

    // ------------------------------------------------------------------------------------------------ draft / save (P4-0)
    // Contract: contracts/agent-builder/draft-api.md. The agents service owns every rule (validation, ETag, versions, audit rows);
    // this controller checks the flag, tenant and action, builds the body from what the browser sent, adds "used_by" to the editor view and
    // passes the answers through unchanged (snake_case, like publish and rollback).

    private static readonly string[] DraftReadSections = { "instructions", "skills", "rules", "knowledge", "tables", "checks", "tools", "formula_tools", "output", "records", "data_tables", "limits", "starter_update", "chat", "kind" };
    private static readonly string[] DraftWriteSections = { "instructions", "skills", "rules", "checks", "formula_tools", "output", "data_tables", "limits", "starter_update", "chat", "kind" };
    private const int UsedByMaxItems = 50;
    private const int UsedByMaxWorkflows = 1000;

    public sealed record DraftSaveRequest(JsonElement? Value, string? Note, string? Etag);
    // The wire name is snake_case like the rest of the rollback contract (web editor, MCP tool, draft-api.md). Without the
    // attribute the flag was silently dropped and a rollback with a waiting draft always answered 409 pending_draft_exists.
    public sealed record DraftRollbackRequest(int? Version, string? Note, string? Etag, [property: JsonPropertyName("discard_pending_draft")] bool? DiscardPendingDraft);

    /// <summary>The editor view of the agent's newest version (instructions, skills, rules and the read-only sections) with the "used by" count.</summary>
    [HttpGet("agents/{slug}/draft")]
    public async Task<IActionResult> DraftGet(string slug, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsRead, cancellationToken);
        if (denied != null)
            return denied;
        var reply = await Send(caller!, HttpMethod.Get, $"agents/{slug}/draft", null, cancellationToken);
        if (!reply.Ok)
            return Reply(reply);
        try
        {
            var node = JsonNode.Parse(reply.Body)?.AsObject();
            if (node == null)
                return StatusCode(503, new { error = "agents_unavailable" });
            node["used_by"] = await UsedByAsync(slug, cancellationToken, await CopySlugsAsync(caller!, slug, cancellationToken));
            return new ContentResult { StatusCode = reply.Status, ContentType = "application/json", Content = node.ToJsonString() };
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            _logger.LogWarning("Agent Builder: unexpected answer shape on drafts.get");
            return StatusCode(503, new { error = "agents_unavailable" });
        }
    }

    [HttpGet("agents/{slug}/draft/sections/{section}")]
    public async Task<IActionResult> DraftSectionGet(string slug, string section, CancellationToken cancellationToken) =>
        !IsSlug(slug) || !DraftReadSections.Contains(section) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/sections/{section}", null, "drafts.section", $"{slug}/{section}", null, cancellationToken);

    /// <summary>Save instructions, skills or rules. Needs the ETag that was read (<c>If-Match</c> header or body <c>etag</c>): a stale one is 409 <c>stale_etag</c>.</summary>
    [HttpPut("agents/{slug}/draft/sections/{section}")]
    public async Task<IActionResult> DraftSectionPut(string slug, string section, [FromBody] DraftSaveRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || !DraftReadSections.Contains(section))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        if (!DraftWriteSections.Contains(section))
            return StatusCode(422, new { error = "section_read_only", section, detail = "Only instructions, skills, rules, checks, formula tools, limits and chat settings can be saved here." });
        var etag = ReadEtag(request?.Etag);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header or the body field etag)." });
        if (request?.Value is not { } value || value.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return BadRequest(new { error = "value_required" });
        // A workflow step and a conversational form each need one type of agent, so a connected agent keeps its type.
        if (section == "kind")
        {
            var usedBy = await UsedByAsync(slug, cancellationToken);
            if (usedBy == null)
                return StatusCode(503, new { error = "workflows_unavailable", detail = "Could not check which workflows use this agent. Try again." });
            if (usedBy["count"]?.GetValue<int>() > 0)
                return StatusCode(409, new { error = "agent_in_use", detail = "Workflows use this agent. Take it out of them before you change its type." });
        }
        var body = new JsonObject { ["value"] = JsonNode.Parse(value.GetRawText()), ["etag"] = etag };
        if (!string.IsNullOrWhiteSpace(request.Note))
            body["note"] = request.Note;
        var reply = await Send(caller!, HttpMethod.Put, $"agents/{slug}/draft/sections/{section}", body.ToJsonString(), cancellationToken);
        Audit("drafts.save", caller!, $"agent={slug} section={section} status={reply.Status}");
        return Reply(reply);
    }

    // ---- Checks editor (P4-4). Contract: contracts/agent-builder/checks-api.md. Saving checks is the section PUT above (section "checks").
    // The helpers below only read or test (route key drafts.read: edit); the agents service owns the builder, the CEL and the tester.

    /// <summary>Checks of the newest version with their plain-language reading, the field picker, templates, operators and tables.</summary>
    [HttpGet("agents/{slug}/draft/checks/editor")]
    public async Task<IActionResult> ChecksEditor(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/checks/editor", null, "checks.editor", slug, null, cancellationToken);

    /// <summary>Recent runs and saved test cases a check can be tested against.</summary>
    [HttpGet("agents/{slug}/draft/checks/samples")]
    public async Task<IActionResult> ChecksSamples(string slug, [FromQuery] int? limit, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/checks/samples?limit={Math.Clamp(limit ?? 30, 1, 100)}", null, "checks.samples", slug, null, cancellationToken);

    /// <summary>Plain-language builder form to CEL and a plain sentence; nothing is stored.</summary>
    [HttpPost("agents/{slug}/draft/checks/compile")]
    public async Task<IActionResult> ChecksCompile(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Post, $"agents/{slug}/draft/checks/compile", request.GetRawText(), "checks.compile", slug, null, cancellationToken);

    /// <summary>Run one check (saved or not yet saved) on a past run, a saved test case or a pasted output; nothing is stored.</summary>
    [HttpPost("agents/{slug}/draft/checks/test")]
    public async Task<IActionResult> ChecksTest(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Post, $"agents/{slug}/draft/checks/test", request.GetRawText(), "checks.test", slug, null, cancellationToken);

    // ---- Tools registry and formula tools (P4-6a). Contract: contracts/agent-builder/tools-api.md. A formula tool is stored inside the agent
    // version, so saving and deleting are drafts.write (edit) like every section; reading and testing are drafts.read (edit). The agents
    // service owns validation (shape and the CEL sandbox), the ETag and the tester; the answers pass through unchanged.

    public sealed record FormulaToolSaveRequest(JsonElement? Tool, bool? Required, string? Note, string? Etag);

    /// <summary>Built-in tools, formula tools, the other tool kinds (coming soon) and the editor helpers (functions, tables, limits).</summary>
    [HttpGet("agents/{slug}/draft/tools")]
    public async Task<IActionResult> ToolsGet(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/tools", null, "tools.get", slug, null, cancellationToken);

    /// <summary>Run a formula tool (saved or not yet saved) on sample inputs; without <c>inputs</c> it only validates. Nothing is stored.</summary>
    [HttpPost("agents/{slug}/draft/tools/formula/test")]
    public async Task<IActionResult> FormulaToolTest(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Post, $"agents/{slug}/draft/tools/formula/test", request.GetRawText(), "tools.formula.test", slug, null, cancellationToken);

    /// <summary>Create or replace one formula tool. Needs the ETag that was read (<c>If-Match</c> or body <c>etag</c>): a stale one is 409 <c>stale_etag</c>.</summary>
    [HttpPut("agents/{slug}/draft/tools/formula/{name}")]
    public async Task<IActionResult> FormulaToolPut(string slug, string name, [FromBody] FormulaToolSaveRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || !ToolNamePattern().IsMatch(name))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        var etag = ReadEtag(request?.Etag);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header or the body field etag)." });
        if (request?.Tool is not { } tool || tool.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "tool_required" });
        var body = new JsonObject { ["tool"] = JsonNode.Parse(tool.GetRawText()), ["etag"] = etag };
        if (request.Required != null)
            body["required"] = request.Required;
        if (!string.IsNullOrWhiteSpace(request.Note))
            body["note"] = request.Note;
        var reply = await Send(caller!, HttpMethod.Put, $"agents/{slug}/draft/tools/formula/{name}", body.ToJsonString(), cancellationToken);
        Audit("tools.formula.save", caller!, $"agent={slug} tool={name} status={reply.Status}");
        return Reply(reply);
    }

    /// <summary>Delete one formula tool (ETag in <c>If-Match</c>).</summary>
    [HttpDelete("agents/{slug}/draft/tools/formula/{name}")]
    public async Task<IActionResult> FormulaToolDelete(string slug, string name, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || !ToolNamePattern().IsMatch(name))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        var etag = ReadEtag(null);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read in the If-Match header." });
        var reply = await Send(caller!, HttpMethod.Delete, $"agents/{slug}/draft/tools/formula/{name}?etag={etag}", null, cancellationToken);
        Audit("tools.formula.delete", caller!, $"agent={slug} tool={name} status={reply.Status}");
        return Reply(reply);
    }

    // ---- Web-service and agent tools (P4-6 b, c). Same rules as the formula tools: stored inside the agent version (save and delete are
    // drafts.write, reading and testing drafts.read, both need edit); the agents service owns validation (host allow-list, the saved secret, the
    // other agent, cycles), the ETag and the testers, and the answers pass through unchanged. The tenant switches (plain http, live test of a web
    // service) are drafts.settings (manage).

    /// <summary>Validate a web-service tool, show the request it would make, or (<c>live: true</c>, only when an administrator allowed it) call the real endpoint.</summary>
    [HttpPost("agents/{slug}/draft/tools/http/test")]
    public Task<IActionResult> HttpToolTest(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) => ToolTestAsync("http", slug, request, cancellationToken);

    /// <summary>Validate an agent tool, show what the other agent would receive, or (<c>run: true</c>) really ask it (uses model tokens).</summary>
    [HttpPost("agents/{slug}/draft/tools/agent/test")]
    public Task<IActionResult> AgentToolTest(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) => ToolTestAsync("agent", slug, request, cancellationToken);

    [HttpPut("agents/{slug}/draft/tools/http/{name}")]
    public Task<IActionResult> HttpToolPut(string slug, string name, [FromBody] FormulaToolSaveRequest? request, CancellationToken cancellationToken) => ToolPutAsync("http", slug, name, request, cancellationToken);

    [HttpPut("agents/{slug}/draft/tools/agent/{name}")]
    public Task<IActionResult> AgentToolPut(string slug, string name, [FromBody] FormulaToolSaveRequest? request, CancellationToken cancellationToken) => ToolPutAsync("agent", slug, name, request, cancellationToken);

    [HttpDelete("agents/{slug}/draft/tools/http/{name}")]
    public Task<IActionResult> HttpToolDelete(string slug, string name, CancellationToken cancellationToken) => ToolDeleteAsync("http", slug, name, cancellationToken);

    [HttpDelete("agents/{slug}/draft/tools/agent/{name}")]
    public Task<IActionResult> AgentToolDelete(string slug, string name, CancellationToken cancellationToken) => ToolDeleteAsync("agent", slug, name, cancellationToken);

    // ---- Connected-system tools: read records live from a connection of the tenant (QuickBooks: find a purchase order). Same rules as the
    // two kinds above; the test looks one record up through the connection, read only.

    /// <summary>Validate a connected-system tool, or (<c>value</c>) look one record up through its connection. Read only; nothing is stored.</summary>
    [HttpPost("agents/{slug}/draft/tools/connected/test")]
    public Task<IActionResult> ConnectedToolTest(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) => ToolTestAsync("connected", slug, request, cancellationToken);

    [HttpPut("agents/{slug}/draft/tools/connected/{name}")]
    public Task<IActionResult> ConnectedToolPut(string slug, string name, [FromBody] FormulaToolSaveRequest? request, CancellationToken cancellationToken) => ToolPutAsync("connected", slug, name, request, cancellationToken);

    [HttpDelete("agents/{slug}/draft/tools/connected/{name}")]
    public Task<IActionResult> ConnectedToolDelete(string slug, string name, CancellationToken cancellationToken) => ToolDeleteAsync("connected", slug, name, cancellationToken);

    [HttpGet("agents/{slug}/draft/tools/settings")]
    public async Task<IActionResult> ToolSettingsGet(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/tools/settings", null, "tools.settings.get", slug, null, cancellationToken);

    /// <summary>The tenant's switches for web-service tools: <c>{"allow_insecure_http": bool?, "live_test_enabled": bool?}</c>. Needs <c>manage</c>.</summary>
    [HttpPut("agents/{slug}/draft/tools/settings")]
    public async Task<IActionResult> ToolSettingsPut(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsSettings, cancellationToken);
        if (denied != null)
            return denied;
        if (request.ValueKind != JsonValueKind.Object)
            return StatusCode(422, new { error = "invalid", detail = "Send {\"allow_insecure_http\": true | false, \"live_test_enabled\": true | false}." });
        var body = new JsonObject();
        foreach (var key in new[] { "allow_insecure_http", "live_test_enabled" })
        {
            if (!request.TryGetProperty(key, out var value))
                continue;
            if (value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                return StatusCode(422, new { error = "invalid", detail = $"{key} must be true or false." });
            body[key] = value.ValueKind == JsonValueKind.True;
        }
        var reply = await Send(caller!, HttpMethod.Put, $"agents/{slug}/draft/tools/settings", body.ToJsonString(), cancellationToken);
        Audit("tools.settings", caller!, $"agent={slug} status={reply.Status}");
        return Reply(reply);
    }

    private async Task<IActionResult> ToolTestAsync(string kind, string slug, JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Post, $"agents/{slug}/draft/tools/{kind}/test", request.GetRawText(), $"tools.{kind}.test", slug, null, cancellationToken);

    private async Task<IActionResult> ToolPutAsync(string kind, string slug, string name, FormulaToolSaveRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || !ToolNamePattern().IsMatch(name))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        var etag = ReadEtag(request?.Etag);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header or the body field etag)." });
        if (request?.Tool is not { } tool || tool.ValueKind != JsonValueKind.Object)
            return BadRequest(new { error = "tool_required" });
        var body = new JsonObject { ["tool"] = JsonNode.Parse(tool.GetRawText()), ["etag"] = etag };
        if (request.Required != null)
            body["required"] = request.Required;
        if (!string.IsNullOrWhiteSpace(request.Note))
            body["note"] = request.Note;
        var reply = await Send(caller!, HttpMethod.Put, $"agents/{slug}/draft/tools/{kind}/{name}", body.ToJsonString(), cancellationToken);
        Audit($"tools.{kind}.save", caller!, $"agent={slug} tool={name} status={reply.Status}");
        return Reply(reply);
    }

    private async Task<IActionResult> ToolDeleteAsync(string kind, string slug, string name, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || !ToolNamePattern().IsMatch(name))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        var etag = ReadEtag(null);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read in the If-Match header." });
        var reply = await Send(caller!, HttpMethod.Delete, $"agents/{slug}/draft/tools/{kind}/{name}?etag={etag}", null, cancellationToken);
        Audit($"tools.{kind}.delete", caller!, $"agent={slug} tool={name} status={reply.Status}");
        return Reply(reply);
    }

    [GeneratedRegex(@"^[a-z][a-z0-9_]{1,39}$")]
    private static partial Regex ToolNamePattern();

    [HttpGet("agents/{slug}/draft/history")]
    public async Task<IActionResult> DraftHistory(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/history", null, "drafts.history", slug, null, cancellationToken);

    /// <summary>What changed between two versions by number (<c>from</c>, <c>to</c>); default: the newest against the one before it.</summary>
    [HttpGet("agents/{slug}/draft/diff")]
    public async Task<IActionResult> DraftDiff(string slug, [FromQuery(Name = "from")] int? from, [FromQuery] int? to, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        if (from is < 1 || to is < 1)
            return BadRequest(new { error = "invalid_version" });
        var query = new List<string>();
        if (from != null)
            query.Add($"from={from}");
        if (to != null)
            query.Add($"to={to}");
        var path = $"agents/{slug}/draft/diff" + (query.Count > 0 ? "?" + string.Join("&", query) : string.Empty);
        return await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, path, null, "drafts.diff", slug, null, cancellationToken);
    }

    /// <summary>Re-publish an earlier version as a new one. Needs the ETag; a draft waiting for its evaluation blocks it unless <c>discard_pending_draft</c>.</summary>
    [HttpPost("agents/{slug}/draft/rollback")]
    public async Task<IActionResult> DraftRollback(string slug, [FromBody] DraftRollbackRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        if (request?.Version is null or < 1)
            return BadRequest(new { error = "version_required" });
        var etag = ReadEtag(request.Etag);
        if (etag == null)
            return StatusCode(422, new { error = "etag_required", detail = "Send the ETag you read (If-Match header or the body field etag)." });
        var body = new JsonObject { ["version"] = request.Version, ["etag"] = etag, ["discard_pending_draft"] = request.DiscardPendingDraft == true };
        if (!string.IsNullOrWhiteSpace(request.Note))
            body["note"] = request.Note;
        var reply = await Send(caller!, HttpMethod.Post, $"agents/{slug}/draft/rollback", body.ToJsonString(), cancellationToken);
        Audit("drafts.rollback", caller!, $"agent={slug} version={request.Version} status={reply.Status}");
        return Reply(reply);
    }

    [HttpGet("agents/{slug}/draft/settings")]
    public async Task<IActionResult> DraftSettingsGet(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/settings", null, "drafts.settings.get", slug, null, cancellationToken);

    /// <summary>Switch the tenant's evaluation gate for Save (<c>{"evaluation_gate": true|false|null}</c>; null = the server default). Needs <c>manage</c>.</summary>
    [HttpPut("agents/{slug}/draft/settings")]
    public async Task<IActionResult> DraftSettingsPut(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsSettings, cancellationToken);
        if (denied != null)
            return denied;
        if (request.ValueKind != JsonValueKind.Object || !request.TryGetProperty("evaluation_gate", out var gate)
            || gate.ValueKind is not (JsonValueKind.True or JsonValueKind.False or JsonValueKind.Null))
            return StatusCode(422, new { error = "invalid", detail = "Send {\"evaluation_gate\": true | false | null}." });
        var body = new JsonObject { ["evaluation_gate"] = gate.ValueKind == JsonValueKind.Null ? null : gate.ValueKind == JsonValueKind.True };
        var reply = await Send(caller!, HttpMethod.Put, $"agents/{slug}/draft/settings", body.ToJsonString(), cancellationToken);
        Audit("drafts.settings", caller!, $"agent={slug} status={reply.Status}");
        return Reply(reply);
    }

    [HttpGet("agents/{slug}/draft/audit")]
    public async Task<IActionResult> DraftAudit(string slug, [FromQuery] int? limit, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/draft/audit?limit={Math.Clamp(limit ?? 50, 1, 200)}", null, "drafts.audit", slug, null, cancellationToken);

    /// <summary>The ETag from the <c>If-Match</c> header (quotes and a weak prefix allowed) or the body; null when absent or not shaped like one (<c>v&lt;n&gt;-&lt;hex&gt;</c>).</summary>
    private string? ReadEtag(string? bodyEtag)
    {
        var raw = Request.Headers["If-Match"].FirstOrDefault() ?? bodyEtag;
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var text = raw.Trim();
        if (text.StartsWith("W/", StringComparison.Ordinal))
            text = text[2..];
        text = text.Trim('"');
        return EtagPattern().IsMatch(text) ? text : null;
    }

    [GeneratedRegex(@"^v\d{1,9}-[0-9a-f]{0,16}$")]
    private static partial Regex EtagPattern();

    private const string ChatFormStepName = "Conversational form";

    /// <summary>
    /// True when the workflow's start form has the Conversational layout and names this agent. A form that cannot be read counts as not
    /// using it, so one bad form does not hide the agent steps of every workflow.
    /// </summary>
    private async Task<bool> ChatFormUsesAsync(string? formId, string slug, CancellationToken cancellationToken)
    {
        var forms = _services.GetService<IFormJsonStorageService>();
        if (forms == null || string.IsNullOrWhiteSpace(formId))
            return false;
        try
        {
            return string.Equals(ChatFormDescriber.AgentOf(await forms.GetFormJsonAsync(formId, cancellationToken)), slug, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent Builder: could not read form {FormId} to see whether it uses agent {Slug}", formId, slug);
            return false;
        }
    }

    /// <summary>
    /// Sets which table one workflow step on this agent reads for each master (<c>recordSources</c>: master name → source), from the
    /// Agent Builder's Tables tab. Only that step of that workflow changes; the rest of the workflow JSON is kept. A blank source is
    /// left out, so the master goes back to the agent's default.
    /// </summary>
    [HttpPut("agents/{slug}/workflows/{workflowId:guid}/steps/{activityId}/record-sources")]
    public async Task<IActionResult> StepRecordSourcesPut(string slug, Guid workflowId, string activityId, [FromBody] StepRecordSourcesRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug) || string.IsNullOrWhiteSpace(activityId) || activityId.Length > MaxSourceLength)
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.DraftsWrite, cancellationToken);
        if (denied != null)
            return denied;
        if (request?.RecordSources is not { } given || given.Count > MaxMasters)
            return BadRequest(new { error = "record_sources_required" });
        var sources = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (master, source) in given)
        {
            if (string.IsNullOrWhiteSpace(master) || master.Length > MaxSourceLength || (source?.Length ?? 0) > MaxSourceLength)
                return BadRequest(new { error = "record_sources_invalid" });
            if (!string.IsNullOrWhiteSpace(source))
                sources[master.Trim()] = source.Trim();
        }

        var repository = _services.GetService<IWorkflowRepository>();
        var storage = _services.GetService<IWorkflowJsonStorageService>();
        if (repository == null || storage == null)
            return StatusCode(503, new { error = "workflows_unavailable" });
        var workflow = await repository.GetByIdAsync(workflowId, cancellationToken);
        if (workflow == null || workflow.IsDeleted)
            return NotFound(new { error = "workflow_not_found" });
        var json = await storage.GetWorkflowJsonAsync(workflowId, cancellationToken);
        // A step may run the agent itself or this workflow's own copy of it.
        var agents = new List<string> { slug };
        agents.AddRange(await CopySlugsAsync(caller!, slug, cancellationToken));
        var updated = WorkflowAgentNodeJson.WithRecordSources(json, activityId, agents, sources);
        if (updated == null)
            return NotFound(new { error = "step_not_found" });
        await storage.SaveWorkflowJsonAsync(workflowId, updated, cancellationToken);
        _logger.LogInformation("Agent Builder: set the tables of step {ActivityId} of workflow {WorkflowId} for agent {Slug}", activityId, workflowId, slug);
        return Ok(new { record_sources = sources });
    }

    private const int MaxMasters = 50;
    private const int MaxSourceLength = 200;

    /// <summary>Body of <see cref="StepRecordSourcesPut"/>.</summary>
    public sealed record StepRecordSourcesRequest([property: JsonPropertyName("record_sources")] Dictionary<string, string?>? RecordSources);

    /// <summary>
    /// Every step of one workflow on this agent, with the table it reads for each master (<c>recordSources</c>: master name →
    /// table source, as the step saved it). The Agent Builder's Tables tab shows these, read-only.
    /// </summary>
    internal static JsonArray UsedBySteps(string? workflowJson, IEnumerable<KeyValuePair<string, AgentNodeSettings>> nodes, string slug)
    {
        var steps = new JsonArray();
        foreach (var (activityId, node) in nodes)
        {
            var sources = new JsonObject();
            foreach (var (master, source) in node.RecordSources ?? new Dictionary<string, string>())
            {
                if (!string.IsNullOrWhiteSpace(master) && !string.IsNullOrWhiteSpace(source))
                    sources[master] = source;
            }

            steps.Add(new JsonObject
            {
                ["activity_id"] = activityId,
                ["node_name"] = WorkflowAgentNodeJson.ReadBlockName(workflowJson, activityId),
                ["record_sources"] = sources,
                // The step runs this workflow's own copy of the agent, not the agent itself.
                ["own_copy"] = !string.Equals(node.AgentSlug, slug, StringComparison.OrdinalIgnoreCase),
            });
        }

        return steps;
    }

    /// <summary>
    /// Workflows with an Agent node on this agent, or a conversational start form that names it (counted per workflow). Null when it could not be read (the panel then says so rather than
    /// showing 0). Reads the stored designer JSON of each workflow of the tenant, at most <see cref="UsedByMaxWorkflows"/>; the list shows
    /// <see cref="UsedByMaxItems"/> items, the count is exact within that limit.
    /// </summary>
    /// <summary>
    /// The slugs of the workflows' own copies of this agent ("this workflow only"), so their steps count as using it. Empty when the
    /// agents service cannot say: the agent's own steps still show.
    /// </summary>
    private async Task<IReadOnlySet<string>> CopySlugsAsync(AgentBuilderCaller caller, string slug, CancellationToken cancellationToken)
    {
        var slugs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var reply = await Send(caller, HttpMethod.Get, $"agents/{slug}/workflow-copies", null, cancellationToken);
            if (!reply.Ok)
                return slugs;
            foreach (var item in JsonNode.Parse(reply.Body)?["copies"]?.AsArray() ?? [])
                if (item?["copy_slug"] is JsonValue v && v.TryGetValue<string>(out var copy) && !string.IsNullOrWhiteSpace(copy))
                    slugs.Add(copy);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or HttpRequestException)
        {
            _logger.LogWarning(ex, "Agent Builder: could not list the workflow copies of agent {Slug}", slug);
        }

        return slugs;
    }

    private async Task<JsonNode?> UsedByAsync(string slug, CancellationToken cancellationToken, IReadOnlySet<string>? copies = null)
    {
        var repository = _services.GetService<IWorkflowRepository>();
        var storage = _services.GetService<IWorkflowJsonStorageService>();
        if (repository == null || storage == null)
            return null;
        try
        {
            var items = new JsonArray();
            var count = 0;
            foreach (var workflow in (await repository.ListAsync(cancellationToken)).Where(w => !w.IsDeleted).Take(UsedByMaxWorkflows))
            {
                var json = await storage.GetWorkflowJsonAsync(workflow.Id, cancellationToken);
                var nodes = WorkflowAgentNodeJson.ReadAll(json)
                    .Where(n => string.Equals(n.Value.AgentSlug, slug, StringComparison.OrdinalIgnoreCase)
                        || (copies != null && copies.Contains(n.Value.AgentSlug))).ToList();
                var chatForm = nodes.Count == 0 && await ChatFormUsesAsync(workflow.FormId, slug, cancellationToken);
                if (nodes.Count == 0 && !chatForm)
                    continue;
                count++;
                if (items.Count >= UsedByMaxItems)
                    continue;
                if (chatForm)
                {
                    // A conversational form always runs the published version.
                    items.Add(new JsonObject
                    {
                        ["workflow_id"] = workflow.Id.ToString("D"),
                        ["workflow_name"] = workflow.Name,
                        ["node_name"] = ChatFormStepName,
                        ["version_policy"] = AgentVersionPolicies.Latest,
                        ["pinned_version"] = null,
                    });
                    continue;
                }

                var first = nodes[0];
                items.Add(new JsonObject
                {
                    ["workflow_id"] = workflow.Id.ToString("D"),
                    ["workflow_name"] = workflow.Name,
                    ["node_name"] = WorkflowAgentNodeJson.ReadBlockName(json, first.Key),
                    ["version_policy"] = first.Value.VersionPolicy,
                    ["pinned_version"] = first.Value.PinnedVersion,
                    ["steps"] = UsedBySteps(json, nodes, slug),
                });
            }

            return new JsonObject { ["count"] = count, ["items"] = items };
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Agent Builder: could not count the workflows that use agent {Slug}", slug);
            return null;
        }
    }

    // ------------------------------------------------------------------------------------------------ mapping (P2-C's mapper)

    public sealed record MappingSuggestRequest(string? FormId, string? AgentSlug, string? VersionId);
    public sealed record MappingValidateRequest(AgentNodeSettings? AgentNode);

    [HttpPost("mapping/suggest")]
    public async Task<IActionResult> MappingSuggest([FromBody] MappingSuggestRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.MappingSuggest, cancellationToken);
        if (denied != null)
            return denied;
        if (string.IsNullOrWhiteSpace(request.FormId) || string.IsNullOrWhiteSpace(request.AgentSlug) || !IsSlug(request.AgentSlug))
            return BadRequest(new { error = "form_and_agent_required" });
        var mapper = _services.GetService<IAgentOutputMapper>();
        if (mapper == null)
            return StatusCode(503, new { error = "mapper_unavailable" });

        var (schema, error) = await OutputSchemaAsync(caller!, request.AgentSlug, request.VersionId, null, cancellationToken);
        if (error != null)
            return error;

        var suggestion = await mapper.SuggestAsync(request.FormId, schema, cancellationToken);
        return Ok(new
        {
            mapping = suggestion.Mapping,
            unmappedOutputPaths = suggestion.UnmappedOutputPaths,
            unmappedControls = suggestion.UnmappedControls.Select(c => new { c.ControlJsonId, c.Label, c.Required }),
        });
    }

    [HttpPost("mapping/validate")]
    public async Task<IActionResult> MappingValidate([FromBody] MappingValidateRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.MappingValidate, cancellationToken);
        if (denied != null)
            return denied;
        var node = request.AgentNode;
        if (node == null || string.IsNullOrWhiteSpace(node.AgentSlug) || !IsSlug(node.AgentSlug))
            return BadRequest(new { error = "agent_node_required" });
        var mapper = _services.GetService<IAgentOutputMapper>();
        if (mapper == null)
            return StatusCode(503, new { error = "mapper_unavailable" });

        var (schema, error) = await OutputSchemaAsync(caller!, node.AgentSlug, null, node, cancellationToken);
        if (error != null)
            return error;

        var issues = await mapper.ValidateAsync(node, schema, cancellationToken);
        return Ok(new { issues });
    }

    // ------------------------------------------------------------------------------------------------ plumbing

    /// <summary>Flag, tenant, authentication and the route's action check. Returns the verified caller, or the refusal to send.</summary>
    private async Task<(AgentBuilderCaller? Caller, IActionResult? Denied)> Gate(string routeKey, CancellationToken cancellationToken)
    {
        var opts = _options.Value;
        var tid = TokenTenant();
        // Flag off or tenant not on the allow-list: the route does not exist for that tenant.
        if (!opts.Enabled || tid == null || !opts.IsTenantAllowed(tid.Value))
            return (null, NotFound(new { error = "agent_builder_disabled" }));
        if (TenantMismatch(tid))
            return (null, StatusCode(403, new { error = "tenant_mismatch" }));

        var userId = AgentBuilderAuthorizer.UserId(User);
        if (userId == null)
            return (null, Unauthorized());

        var perms = await _authorizer.GetPermissionsAsync(cancellationToken);
        foreach (var needed in opts.RequiredActions(routeKey))
        {
            if (!perms.Has(needed))
                return (null, StatusCode(403, new { error = "forbidden", action = needed }));
        }

        var actions = AgentActions.All.Where(perms.Has).ToList();
        return (new AgentBuilderCaller(tid.Value, userId.Value.ToString("D"), perms.IsStaff, actions, CorrelationId(), perms.IsAdmin), null);
    }

    private async Task<IActionResult> Proxy(
        string routeKey, HttpMethod method, string path, string? body, string auditRoute, string? target,
        Func<string, JsonNode?>? map, CancellationToken cancellationToken, IReadOnlyDictionary<string, string>? headers = null)
    {
        var (caller, denied) = await Gate(routeKey, cancellationToken);
        if (denied != null)
            return denied;

        var reply = await Send(caller!, method, path, body, cancellationToken, headers);
        if (method != HttpMethod.Get)
            Audit(auditRoute, caller!, $"target={target} status={reply.Status}");
        if (reply.Ok && map != null)
        {
            try
            {
                return StatusCode(reply.Status, map(reply.Body));
            }
            catch (Exception ex) when (ex is JsonException or InvalidOperationException)
            {
                _logger.LogWarning("Agent Builder: unexpected answer shape on {Route}", auditRoute);
                return StatusCode(503, new { error = "agents_unavailable" });
            }
        }

        return Reply(reply);
    }

    /// <summary>
    /// Calls the agents service. On writes, <c>X-Expect-Save-Mode: draft|live</c> from the caller is passed on (gap G-14: the MCP server
    /// sends <c>draft</c> when it did not ask the person, and the agents refuse a save that would go live with 409 <c>save_would_be_live</c>).
    /// <paramref name="extra"/> adds headers a route decided on (publish <c>If-Match</c>, evaluation <c>Idempotency-Key</c>).
    /// </summary>
    private Task<AgentBuilderReply> Send(
        AgentBuilderCaller caller, HttpMethod method, string path, string? body, CancellationToken cancellationToken,
        IReadOnlyDictionary<string, string>? extra = null)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (method != HttpMethod.Get && ExpectedSaveMode() is { } mode)
            headers["X-Expect-Save-Mode"] = mode;
        foreach (var (name, value) in extra ?? new Dictionary<string, string>())
            headers[name] = value;
        return _client.SendAsync(caller, method, path, body, headers.Count > 0 ? headers : null, cancellationToken);
    }

    /// <summary><c>X-Expect-Save-Mode</c> of the request when it is <c>draft</c> or <c>live</c>; null otherwise (ignored).</summary>
    private string? ExpectedSaveMode()
    {
        var raw = Request.Headers["X-Expect-Save-Mode"].FirstOrDefault()?.Trim().ToLowerInvariant();
        return raw is "draft" or "live" ? raw : null;
    }

    /// <summary>
    /// Passes an agents answer to the browser: JSON as it came for 2xx; for refusals the agents' <c>detail</c> object (for example the
    /// publish gate's <c>{"error":"publish_gate_failed","reasons":[..]}</c>) or <c>{"error":..,"detail":..}</c>.
    /// </summary>
    private IActionResult Reply(AgentBuilderReply reply)
    {
        if (string.IsNullOrWhiteSpace(reply.Body))
            return StatusCode(reply.Status);
        if (reply.Ok || reply.ErrorCode != null)
            return new ContentResult { StatusCode = reply.Status, ContentType = "application/json", Content = reply.Body };

        try
        {
            var root = JsonNode.Parse(reply.Body);
            var detail = root?["detail"];
            if (detail is JsonObject obj && obj["error"] != null)
                return new ContentResult { StatusCode = reply.Status, ContentType = "application/json", Content = obj.ToJsonString() };
            var error = reply.Status switch { 404 => "not_found", 409 => "conflict", 422 => "invalid", 429 => "rate_limited", _ => "error" };
            return new ContentResult
            {
                StatusCode = reply.Status,
                ContentType = "application/json",
                Content = new JsonObject { ["error"] = error, ["detail"] = detail?.DeepClone() }.ToJsonString(),
            };
        }
        catch (JsonException)
        {
            return StatusCode(reply.Status, new { error = "error" });
        }
    }

    private async Task<(JsonElement Schema, IActionResult? Error)> OutputSchemaAsync(
        AgentBuilderCaller caller, string slug, string? versionId, AgentNodeSettings? node, CancellationToken cancellationToken)
    {
        var id = versionId;
        if (id == null)
        {
            var versions = await Send(caller, HttpMethod.Get, $"agents/{slug}/versions", null, cancellationToken);
            if (!versions.Ok)
                return (default, Reply(versions));
            var list = JsonNode.Parse(versions.Body)?["versions"]?.AsArray() ?? [];
            JsonNode? pick = node is { VersionPolicy: AgentVersionPolicies.Pinned, PinnedVersion: not null }
                ? list.FirstOrDefault(v => v?["number"]?.GetValue<int>() == node.PinnedVersion)
                : list.FirstOrDefault(v => v?["state"]?.GetValue<string>() == "published");
            id = pick?["id"]?.GetValue<string>();
            if (id == null)
                return (default, NotFound(new { error = "version_not_found" }));
        }
        else if (!Guid.TryParse(id, out _))
        {
            return (default, BadRequest(new { error = "invalid_version_id" }));
        }

        var summary = await Send(caller, HttpMethod.Get, $"agent-versions/{id}/summary", null, cancellationToken);
        if (!summary.Ok)
            return (default, Reply(summary));
        var schema = JsonNode.Parse(summary.Body)?["output_schema"];
        using var doc = JsonDocument.Parse(schema?.ToJsonString() ?? "{}");
        return (doc.RootElement.Clone(), null);
    }

    private async Task<int> ResolveVersionNumberAsync(AgentBuilderCaller caller, string slug, string? versionId, CancellationToken cancellationToken)
    {
        var reply = await Send(caller, HttpMethod.Get, $"agents/{slug}/versions", null, cancellationToken);
        if (!reply.Ok)
            return 0;
        var list = JsonNode.Parse(reply.Body)?["versions"]?.AsArray() ?? [];
        var pick = versionId != null
            ? list.FirstOrDefault(v => string.Equals(v?["id"]?.GetValue<string>(), versionId, StringComparison.OrdinalIgnoreCase))
            : list.FirstOrDefault(v => v?["state"]?.GetValue<string>() == "published");
        return pick?["number"]?.GetValue<int>() ?? 0;
    }

    /// <summary>The tenant of the verified token (<c>tid</c>). Staff and tenant users alike: the agents are always called for this tenant.</summary>
    private Guid? TokenTenant() =>
        Guid.TryParse(User.FindFirstValue("tid") ?? User.FindFirstValue("http://schemas.microsoft.com/identity/claims/tenantid"), out var id) ? id : null;

    /// <summary>The request selected another tenant (X-Tenant-Id) than the token was issued for: refuse rather than guess.</summary>
    private bool TenantMismatch(Guid? tid)
    {
        var resolved = _tenant.GetTenantId();
        return tid != null && resolved != null && resolved != tid;
    }

    private string CorrelationId()
    {
        var sent = Request.Headers["X-Correlation-ID"].FirstOrDefault();
        return sent is { Length: > 0 and <= 64 } && CorrelationPattern().IsMatch(sent) ? sent : HttpContext.TraceIdentifier;
    }

    /// <summary>Audit line for write routes: user id, tenant, route, target ids, correlation id. Never inputs, documents or outputs.</summary>
    private void Audit(string route, AgentBuilderCaller caller, string detail) =>
        _logger.LogInformation(
            "Agent Builder write: userId={UserId} tenant={TenantId} route={Route} {Detail} correlation={Correlation}",
            caller.UserId, caller.TenantId, route, detail, caller.CorrelationId);

    // ------------------------------------------------------------------------------------------------ mapping of agents bodies

    private static JsonNode? MapAgentsList(string body)
    {
        var agents = new JsonArray();
        foreach (var a in JsonNode.Parse(body)?["agents"]?.AsArray() ?? [])
        {
            if (a == null)
                continue;
            agents.Add(new JsonObject
            {
                ["slug"] = a["slug"]?.DeepClone(),
                ["name"] = a["name"]?.DeepClone(),
                ["description"] = a["description"]?.DeepClone(),
                ["kind"] = a["kind"]?.DeepClone(),
                ["status"] = a["status"]?.DeepClone(),
                ["currentVersion"] = a["current_version"]?.DeepClone(),
                ["currentVersionId"] = a["current_version_id"]?.DeepClone(),
                ["icon"] = a["icon"]?.DeepClone(),
                ["display"] = new JsonObject { ["tabTitle"] = a["display"]?["tab_title"]?.DeepClone() },
                ["updatedAt"] = a["updated_at"]?.DeepClone(),
                // Released by EZOFIS into this tenant: the designer shows it read-only (its text is not readable here).
                ["managed"] = a["managed"]?.GetValueKind() == System.Text.Json.JsonValueKind.True,
            });
        }

        return new JsonObject { ["agents"] = agents };
    }

    private static JsonNode? MapVersions(string body)
    {
        var versions = new JsonArray();
        foreach (var v in JsonNode.Parse(body)?["versions"]?.AsArray() ?? [])
        {
            if (v == null)
                continue;
            versions.Add(new JsonObject
            {
                ["id"] = v["id"]?.DeepClone(),
                ["number"] = v["number"]?.DeepClone(),
                ["state"] = v["state"]?.DeepClone(),
                ["publishedAt"] = v["published_at"]?.DeepClone(),
                ["note"] = v["note"]?.DeepClone(),
                ["contentHash"] = v["content_hash"]?.DeepClone(),
            });
        }

        return new JsonObject { ["versions"] = versions };
    }

    // ------------------------------------------------------------------------------------------------ small helpers

    [GeneratedRegex("^[A-Za-z0-9._-]+$")]
    private static partial Regex CorrelationPattern();

    [GeneratedRegex("^[a-z0-9][a-z0-9_-]{0,127}$")]
    private static partial Regex SlugPattern();

    [GeneratedRegex(@"[^A-Za-z0-9._\- ]")]
    private static partial Regex UnsafeFileNameChars();

    public static bool IsSlug(string? slug) => !string.IsNullOrEmpty(slug) && SlugPattern().IsMatch(slug);

    /// <summary>True only for a path produced by <see cref="BuildTestFilePath"/>: <c>agent-test/yyyy/MM/dd/{32 hex}_{name}</c>.</summary>
    public static bool IsTestFilePath(string? path) =>
        !string.IsNullOrEmpty(path)
        && Regex.IsMatch(path, @"^agent-test/\d{4}/\d{2}/\d{2}/[0-9a-f]{32}_[A-Za-z0-9._\- ]{1,120}$")
        && !path.Contains("..", StringComparison.Ordinal);

    public static string BuildTestFilePath(string? fileName, DateTime utcNow)
    {
        var name = Path.GetFileName((fileName ?? string.Empty).Replace('\\', '/').Split('/').Last());
        name = UnsafeFileNameChars().Replace(name, "_").Trim(' ', '.');
        if (string.IsNullOrWhiteSpace(name))
            name = "document.pdf";
        if (name.Length > 120)
        {
            var ext = Path.GetExtension(name);
            name = name[..(120 - ext.Length)] + ext;
        }

        return $"{TestFilesFolder}/{utcNow:yyyy}/{utcNow:MM}/{utcNow:dd}/{Guid.NewGuid():N}_{name}";
    }
}
