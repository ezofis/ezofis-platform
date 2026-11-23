using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;

namespace SaaSApp.Api.Controllers;

// Edit scope of an agent step (contracts/agent-builder/workflow-copy-api.md): "this workflow only" is an own copy of the agent. The agents service owns
// the copy, its versions and its audit; these routes only gate (flag, tenant, action) and pass through. Promote changes the shared agent for every
// workflow, so it needs a Tenant Admin or EZOFIS staff on top of the edit action. Editing the copy itself uses the ordinary draft and data routes with
// the copy's slug.
public sealed partial class AgentBuilderController
{
    public sealed record WorkflowCopyRequest(string? WorkflowId);

    public sealed record PromoteCopyRequest(string? Note);

    /// <summary>The live copies of a shared agent, for one workflow (<c>?workflowId=</c>) or all, each with <c>updateAvailable</c>.</summary>
    [HttpGet("agents/{slug}/workflow-copies")]
    public async Task<IActionResult> WorkflowCopies(string slug, [FromQuery] string? workflowId, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var query = "";
        if (!string.IsNullOrWhiteSpace(workflowId))
        {
            if (!Guid.TryParse(workflowId, out var wf))
                return BadRequest(new { error = "workflow_required" });
            query = "?workflow_id=" + wf.ToString("D");
        }

        return await Proxy(AgentBuilderRoutes.CopiesRead, HttpMethod.Get, $"agents/{slug}/workflow-copies{query}", null, "copies.list", slug, MapCopies, cancellationToken);
    }

    /// <summary>Make (or return) the workflow's own copy of the agent. The copy starts as the agent's live version with its tables.</summary>
    [HttpPost("agents/{slug}/workflow-copies")]
    public async Task<IActionResult> WorkflowCopyCreate(string slug, [FromBody] WorkflowCopyRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        if (request?.WorkflowId is not { } text || !Guid.TryParse(text, out var wf))
            return BadRequest(new { error = "workflow_required" });
        var body = new JsonObject { ["workflow_id"] = wf.ToString("D") }.ToJsonString();
        return await Proxy(AgentBuilderRoutes.CopiesWrite, HttpMethod.Post, $"agents/{slug}/workflow-copies", body, "copies.create", slug, MapCopy, cancellationToken);
    }

    [HttpGet("workflow-copies/{copySlug}")]
    public async Task<IActionResult> WorkflowCopyGet(string copySlug, CancellationToken cancellationToken) =>
        !IsSlug(copySlug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.CopiesRead, HttpMethod.Get, $"workflow-copies/{copySlug}", null, "copies.get", copySlug, MapCopy, cancellationToken);

    /// <summary>Write the shared agent's live version onto the copy as a DRAFT to review. Edits made only in the copy are replaced in that draft.</summary>
    [HttpPost("workflow-copies/{copySlug}/update-from-shared")]
    public async Task<IActionResult> WorkflowCopyUpdate(string copySlug, CancellationToken cancellationToken) =>
        !IsSlug(copySlug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.CopiesWrite, HttpMethod.Post, $"workflow-copies/{copySlug}/update-from-shared", "{}", "copies.update", copySlug, MapCopy, cancellationToken);

    /// <summary>A copy of the copy for another workflow (a copied or exported workflow gets its own).</summary>
    [HttpPost("workflow-copies/{copySlug}/clone")]
    public async Task<IActionResult> WorkflowCopyClone(string copySlug, [FromBody] WorkflowCopyRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(copySlug))
            return NotFound();
        if (request?.WorkflowId is not { } text || !Guid.TryParse(text, out var wf))
            return BadRequest(new { error = "workflow_required" });
        var body = new JsonObject { ["workflow_id"] = wf.ToString("D") }.ToJsonString();
        return await Proxy(AgentBuilderRoutes.CopiesWrite, HttpMethod.Post, $"workflow-copies/{copySlug}/clone", body, "copies.clone", copySlug, MapCopy, cancellationToken);
    }

    /// <summary>Retire the copy (the workflow was deleted, or the step goes back to the shared agent). Archived, never deleted.</summary>
    [HttpPost("workflow-copies/{copySlug}/archive")]
    public async Task<IActionResult> WorkflowCopyArchive(string copySlug, CancellationToken cancellationToken) =>
        !IsSlug(copySlug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.CopiesWrite, HttpMethod.Post, $"workflow-copies/{copySlug}/archive", "{}", "copies.archive", copySlug, MapCopy, cancellationToken);

    /// <summary>The copy becomes a new live version of the shared agent for every workflow that uses it. Tenant Admin or EZOFIS staff only.</summary>
    [HttpPost("workflow-copies/{copySlug}/promote")]
    public async Task<IActionResult> WorkflowCopyPromote(string copySlug, [FromBody] PromoteCopyRequest? request, CancellationToken cancellationToken)
    {
        if (!IsSlug(copySlug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.CopiesPromote, cancellationToken);
        if (denied != null)
            return denied;
        if (!caller!.IsStaff && !caller.IsTenantAdmin)
            return StatusCode(403, new { error = "forbidden", detail = "Only a Tenant Admin can change the shared agent for every workflow." });
        var note = request?.Note is { } n && n.Trim().Length > 0 ? n.Trim() : null;
        if (note is { Length: > 300 })
            return BadRequest(new { error = "note_too_long" });
        var body = new JsonObject { ["note"] = note }.ToJsonString();
        var reply = await _client.SendAsync(caller, HttpMethod.Post, $"workflow-copies/{copySlug}/promote", body, cancellationToken);
        Audit("copies.promote", caller, $"target={copySlug} status={reply.Status}");
        if (reply.Ok)
        {
            try
            {
                return StatusCode(reply.Status, MapCopy(reply.Body));
            }
            catch (Exception ex) when (ex is JsonException or InvalidOperationException)
            {
                return StatusCode(503, new { error = "agents_unavailable" });
            }
        }

        return Reply(reply);
    }

    private static JsonNode? MapCopies(string body)
    {
        var copies = new JsonArray();
        foreach (var item in JsonNode.Parse(body)?["copies"]?.AsArray() ?? [])
            if (item != null)
                copies.Add(MapCopy(item.ToJsonString()));
        return new JsonObject { ["copies"] = copies };
    }

    /// <summary>The copy as the browser sees it: camelCase, no internal ids. <c>created</c>, <c>outcome</c> and the version numbers pass through when present.</summary>
    private static JsonNode? MapCopy(string body)
    {
        var r = JsonNode.Parse(body) as JsonObject ?? new JsonObject();
        return new JsonObject
        {
            ["created"] = r["created"]?.DeepClone(),
            ["copySlug"] = r["copy_slug"]?.DeepClone(),
            ["copyName"] = r["copy_name"]?.DeepClone(),
            ["baseSlug"] = r["base_slug"]?.DeepClone(),
            ["baseName"] = r["base_name"]?.DeepClone(),
            ["workflowId"] = r["workflow_id"]?.DeepClone(),
            ["state"] = r["state"]?.DeepClone(),
            ["basedOnVersion"] = r["based_on_version"]?.DeepClone(),
            ["sharedLiveVersion"] = r["shared_live_version"]?.DeepClone(),
            ["copyLiveVersion"] = r["copy_live_version"]?.DeepClone(),
            ["updateAvailable"] = r["update_available"]?.DeepClone(),
            ["outcome"] = r["outcome"]?.DeepClone(),
            ["draftVersion"] = r["draft_version"]?.DeepClone(),
            ["sharedVersion"] = r["shared_version"]?.DeepClone(),
        };
    }
}
