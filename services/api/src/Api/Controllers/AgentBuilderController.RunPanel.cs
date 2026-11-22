using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

// Agent Builder P4-10 (run panel and trace viewer; contracts/agent-builder/run-panel-api.md). Three additions, none of which writes to a ticket:
// a test run on a real ticket (the inputs the node would send), the run history of one agent, and test sets (save a run as a test case).
public sealed partial class AgentBuilderController
{
    private const int HistoryMax = 50;

    /// <summary>
    /// Resolves the inputs of a <c>ticket_readonly</c> test run the way the workflow node would (attachments, field mappings, upstream steps), after the
    /// same check the ticket's own agent endpoints make: the caller must be able to open the ticket's workflow. Reads only.
    /// </summary>
    private async Task<(JsonObject? Inputs, IActionResult? Error)> ResolveTicketInputsAsync(AgentBuilderCaller caller, TestRunRequest request, CancellationToken cancellationToken)
    {
        var source = request.Source;
        if (source is null || !Guid.TryParse(source.WorkflowId, out var workflowId) || !Guid.TryParse(source.InstanceId, out var instanceId)
            || string.IsNullOrWhiteSpace(source.ActivityId) || source.ActivityId.Length > 80)
            return (null, BadRequest(new { error = "ticket_required", detail = "Give the workflow, the ticket and the node (workflowId, instanceId, activityId)." }));

        var engine = _services.GetService<IAgentStepService>();
        var security = _services.GetService<IWorkflowSecurityService>();
        if (engine == null || security == null)
            return (null, StatusCode(503, new { error = "engine_unavailable" }));
        if (!Guid.TryParse(caller.UserId, out var userId) || !await AgentTicketAccess.CanOpenAsync(security, userId, workflowId, cancellationToken))
            return (null, StatusCode(403, new { error = "forbidden", detail = "You cannot open this ticket's workflow." }));

        JsonElement? resolved;
        try
        {
            resolved = await engine.BuildTestInputsAsync(caller.TenantId, workflowId, instanceId, source.ActivityId, request.AgentNode, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return (null, StatusCode(422, new { error = "bad_input", detail = ex.Message }));
        }

        if (resolved is not { } element)
            return (null, NotFound(new { error = "ticket_or_node_not_found" }));
        return (JsonNode.Parse(element.GetRawText()) as JsonObject ?? new JsonObject(), null);
    }

    // ------------------------------------------------------------------------------------------------ run history

    /// <summary>
    /// The latest runs of one agent, any status: tests and ticket runs. Per row: when, status, outcome, version, whether it was a test, and who
    /// (<c>mine</c>; the user id only for a Tenant Admin or EZOFIS staff). The run id is the handle that opens the trace; it is never shown.
    /// </summary>
    [HttpGet("agents/{slug}/run-history")]
    public async Task<IActionResult> RunHistory(string slug, [FromQuery] int? limit, CancellationToken cancellationToken)
    {
        if (!IsSlug(slug))
            return NotFound();
        var (caller, denied) = await Gate(AgentBuilderRoutes.RunGet, cancellationToken);
        if (denied != null)
            return denied;
        var take = Math.Clamp(limit ?? 20, 1, HistoryMax);
        var reply = await _client.SendAsync(caller!, HttpMethod.Get, $"agent-runs?agent={Uri.EscapeDataString(slug)}&limit={take}", null, cancellationToken);
        if (!reply.Ok)
            return Reply(reply);
        try
        {
            var internals = AgentRunVisibility.CanSeeInternals(caller!);
            var runs = new JsonArray();
            foreach (var r in JsonNode.Parse(reply.Body)?["runs"]?.AsArray() ?? [])
            {
                var actor = r?["actor"]?.GetValue<string>();
                var sourceKind = r?["source_kind"]?.GetValue<string>();
                var row = new JsonObject
                {
                    ["id"] = r?["id"]?.DeepClone(),
                    ["status"] = r?["status"]?.DeepClone(),
                    ["outcome"] = r?["outcome"]?.DeepClone(),
                    ["startedAt"] = r?["started_at"]?.DeepClone(),
                    ["finishedAt"] = r?["finished_at"]?.DeepClone(),
                    ["version"] = r?["agent_version"]?.DeepClone(),
                    ["isTest"] = sourceKind == "test",
                    ["onTicket"] = !string.IsNullOrEmpty(r?["instance_id"]?.GetValue<string>()),
                    ["mine"] = !string.IsNullOrEmpty(actor) && string.Equals(actor, caller!.UserId, StringComparison.OrdinalIgnoreCase),
                };
                if (internals)
                    row["actor"] = actor;
                runs.Add(row);
            }

            return Ok(new JsonObject { ["runs"] = runs });
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            _logger.LogWarning("Agent Builder: unexpected answer shape on run-history");
            return StatusCode(503, new { error = "agents_unavailable" });
        }
    }

    // ------------------------------------------------------------------------------------------------ test sets

    /// <summary>The agent's test sets with their cases (names only, never inputs or expected outputs).</summary>
    [HttpGet("agents/{slug}/test-sets")]
    public async Task<IActionResult> TestSets(string slug, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : await Proxy(AgentBuilderRoutes.DraftsRead, HttpMethod.Get, $"agents/{slug}/test-sets", null, "test-sets.list", slug, null, cancellationToken);

    /// <summary>Save what was run (message, sample files or a ticket reference) with the expected output the builder edited as a test case.</summary>
    [HttpPost("agents/{slug}/test-cases")]
    public async Task<IActionResult> SaveTestCase(string slug, [FromBody] JsonElement request, CancellationToken cancellationToken) =>
        !IsSlug(slug) ? NotFound()
            : request.ValueKind != JsonValueKind.Object ? BadRequest(new { error = "body_required" })
            : await Proxy(AgentBuilderRoutes.DraftsWrite, HttpMethod.Post, $"agents/{slug}/test-cases", request.GetRawText(), "test-cases.save", slug, null, cancellationToken);
}
