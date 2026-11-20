using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Admin Agent Activity report: what each AI agent step (AP agent, Qualify, Quote, …) did in a workflow, read from
/// <c>ai.agent_request_logs</c>. Read only. Email runs come from <c>api/email-ingest/activity</c>.
/// </summary>
[ApiController]
[Route("api/agent-activity")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class AgentActivityController : ControllerBase
{
    private readonly AgentActivityStore _store;

    public AgentActivityController(AgentActivityStore store)
    {
        _store = store;
    }

    /// <summary>Workflows that have agent runs, with the agents that ran (for the icon and the tabs).</summary>
    [HttpGet("workflows")]
    [ProducesResponseType(typeof(IReadOnlyList<AgentWorkflowSummary>), StatusCodes.Status200OK)]
    public async Task<IActionResult> Workflows(CancellationToken cancellationToken)
    {
        try
        {
            return Ok(await _store.ListWorkflowsAsync(cancellationToken));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Runs of one agent in one workflow between <paramref name="fromUtc"/> and <paramref name="toUtc"/>.</summary>
    [HttpGet("workflows/{workflowId:guid}/runs")]
    [ProducesResponseType(typeof(IReadOnlyList<AgentRunItem>), StatusCodes.Status200OK)]
    public async Task<IActionResult> Runs(
        Guid workflowId,
        [FromQuery] string agent,
        [FromQuery] DateTime fromUtc,
        [FromQuery] DateTime toUtc,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(agent))
            return BadRequest(new { error = "agent is required." });
        try
        {
            return Ok(await _store.ListRunsAsync(
                workflowId,
                agent.Trim(),
                DateTime.SpecifyKind(fromUtc.ToUniversalTime(), DateTimeKind.Utc),
                DateTime.SpecifyKind(toUtc.ToUniversalTime(), DateTimeKind.Utc),
                cancellationToken));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }
}
