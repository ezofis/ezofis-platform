using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Admin Agent Activity report: what each AI agent step (AP agent, Qualify, Quote, …) did in a workflow, read from
/// <c>ai.agent_request_logs</c>. Email runs come from <c>api/email-ingest/activity</c>. The only write is Retry,
/// which runs a stopped MJB_US request again from its agent step.
/// </summary>
[ApiController]
[Route("api/agent-activity")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class AgentActivityController : ControllerBase
{
    private readonly AgentActivityStore _store;
    private readonly IServiceProvider _services;

    public AgentActivityController(AgentActivityStore store, IServiceProvider services)
    {
        _store = store;
        _services = services;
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

    /// <summary>Retry button: runs the request again from the agent step it stopped at (MJB_US only).</summary>
    [HttpPost("workflows/{workflowId:guid}/runs/retry")]
    public async Task<IActionResult> Retry(
        Guid workflowId,
        [FromBody] AgentRunRetryRequest request,
        CancellationToken cancellationToken)
    {
        if (request is null || request.InstanceId == Guid.Empty)
            return BadRequest(new { error = "instanceId is required." });
        try
        {
            var jobId = await _services.GetRequiredService<IMjbUsAgentRetryService>().RetryAsync(
                workflowId,
                request.InstanceId,
                _services.GetRequiredService<ICurrentUserProvider>().GetUserId(),
                cancellationToken);
            return Ok(new { jobId });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }
}

/// <summary>The request to run again.</summary>
public sealed record AgentRunRetryRequest(Guid InstanceId);
