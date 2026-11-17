using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

// Agent Builder P4-5 (form binding and mapping editor). Same gate as mapping/suggest and mapping/validate (the route keys are reused,
// so the role table needs no new entries): the form schema needs the suggest action, the preview and the run picker need what their twins need.
public sealed partial class AgentBuilderController
{
    public sealed record FormSchemaRequest(string? FormId);
    public sealed record MappingPreviewRequest(AgentNodeSettings? AgentNode, string? RunId);

    /// <summary>The form's fields as the output the agent would have to give: types, choices, calculated controls, plus the agent-only fields.</summary>
    [HttpPost("mapping/form-schema")]
    public async Task<IActionResult> MappingFormSchema([FromBody] FormSchemaRequest request, CancellationToken cancellationToken)
    {
        var (_, denied) = await Gate(AgentBuilderRoutes.MappingSuggest, cancellationToken);
        if (denied != null)
            return denied;
        if (string.IsNullOrWhiteSpace(request.FormId))
            return BadRequest(new { error = "form_required" });
        var editor = _services.GetService<IAgentMappingEditor>();
        if (editor == null)
            return StatusCode(503, new { error = "mapper_unavailable" });

        var schema = await editor.DeriveFormSchemaAsync(request.FormId.Trim(), cancellationToken);
        if (schema.Fields.Count == 0)
            return NotFound(new { error = "form_not_found" });
        return Ok(new
        {
            formId = schema.FormId,
            fields = schema.Fields,
            agentFields = schema.AgentFields,
            jsonSchema = schema.JsonSchema,
        });
    }

    /// <summary>Dry run of the mapper on a past run's output. Writes nothing, takes no series number.</summary>
    [HttpPost("mapping/preview")]
    public async Task<IActionResult> MappingPreview([FromBody] MappingPreviewRequest request, CancellationToken cancellationToken)
    {
        var (caller, denied) = await Gate(AgentBuilderRoutes.MappingValidate, cancellationToken);
        if (denied != null)
            return denied;
        var node = request.AgentNode;
        if (node == null || string.IsNullOrWhiteSpace(node.AgentSlug) || !IsSlug(node.AgentSlug) || node.Form == null)
            return BadRequest(new { error = "agent_node_required" });
        if (!Guid.TryParse(request.RunId, out var runId))
            return BadRequest(new { error = "run_required" });
        var editor = _services.GetService<IAgentMappingEditor>();
        if (editor == null)
            return StatusCode(503, new { error = "mapper_unavailable" });

        var reply = await _client.SendAsync(caller!, HttpMethod.Get, $"agent-runs/{runId:D}?detail=summary", null, cancellationToken);
        if (!reply.Ok)
            return Reply(reply);

        JsonNode? run;
        try
        {
            run = JsonNode.Parse(reply.Body)?["run"];
        }
        catch (JsonException)
        {
            return StatusCode(503, new { error = "agents_unavailable" });
        }

        var runAgent = run?["agent"]?.ToString();
        if (!string.IsNullOrEmpty(runAgent) && !string.Equals(runAgent, node.AgentSlug, StringComparison.OrdinalIgnoreCase))
            return StatusCode(422, new { error = "run_of_other_agent" });

        // An accepted output, or - for a run that went to review - the output it was sent for review with (shown as such).
        var output = run?["output"];
        var fromReview = false;
        if (output is not JsonObject)
        {
            output = run?["review"]?["rejected_output"];
            fromReview = output is JsonObject;
        }

        if (output is not JsonObject)
            return StatusCode(422, new { error = "run_has_no_output" });

        using var doc = JsonDocument.Parse(output.ToJsonString());
        var preview = await editor.PreviewAsync(new AgentMappingPreviewRequest { Settings = node, Output = doc.RootElement.Clone() }, cancellationToken);
        return Ok(new
        {
            runId = runId.ToString("D"),
            outputFromReview = fromReview,
            rows = preview.Rows,
            warnings = preview.Warnings,
        });
    }

    /// <summary>Recent finished runs of one agent, for the preview's run picker.</summary>
    [HttpGet("runs")]
    public async Task<IActionResult> ListRuns([FromQuery] string? agentSlug, [FromQuery] int? limit, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(agentSlug) || !IsSlug(agentSlug))
            return BadRequest(new { error = "agent_required" });
        var take = Math.Clamp(limit ?? 20, 1, 50);
        return await Proxy(AgentBuilderRoutes.RunGet, HttpMethod.Get,
            $"agent-runs?agent={Uri.EscapeDataString(agentSlug)}&status=succeeded&limit={take}", null, "runs.list", agentSlug,
            body =>
            {
                var list = JsonNode.Parse(body)?["runs"]?.AsArray() ?? [];
                var runs = new JsonArray();
                foreach (var r in list)
                {
                    runs.Add(new JsonObject
                    {
                        ["id"] = r?["id"]?.DeepClone(),
                        ["status"] = r?["status"]?.DeepClone(),
                        ["outcome"] = r?["outcome"]?.DeepClone(),
                        ["startedAt"] = r?["started_at"]?.DeepClone(),
                        ["instanceId"] = r?["instance_id"]?.DeepClone(),
                        ["source"] = r?["source"]?.DeepClone(),
                    });
                }

                return new JsonObject { ["runs"] = runs };
            }, cancellationToken);
    }
}
