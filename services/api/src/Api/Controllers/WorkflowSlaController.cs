using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Designer SLA helpers: preview Advanced SLA rules from the workflow settings before saving, and read
/// a ticket's SLA timers and history. Saving the SLA itself goes through the workflow save (validated by
/// <c>WorkflowSlaSettingsValidator</c>).
/// </summary>
[ApiController]
[Route("api/workflow-sla")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowSlaController : ControllerBase
{
    private readonly IWorkflowSlaInsightService _insight;

    public WorkflowSlaController(IWorkflowSlaInsightService insight)
    {
        _insight = insight;
    }

    /// <summary>Which rule and SLA Master entry a request with these form values gets, and its deadlines.</summary>
    [HttpPost("preview")]
    [ProducesResponseType(typeof(WorkflowSlaPreviewResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Preview([FromBody] WorkflowSlaPreviewRequest? body, CancellationToken cancellationToken)
    {
        if (body is null)
            return BadRequest(new { error = "Request body is required." });

        try
        {
            return Ok(await _insight.PreviewAsync(body, cancellationToken));
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Where this tenant's workflows use SLA forms: the workflow, the stage, and which entries.</summary>
    [HttpGet("form-usage")]
    [ProducesResponseType(typeof(IReadOnlyList<SaaSApp.Workflow.Application.Workflows.WorkflowSlaFormUsageRow>), StatusCodes.Status200OK)]
    public async Task<IActionResult> FormUsage(CancellationToken cancellationToken) =>
        Ok(await _insight.GetFormUsageAsync(cancellationToken));

    /// <summary>Which workflows have a response SLA (on a stage) and / or a resolution SLA, for the workflow list.</summary>
    [HttpGet("overview")]
    [ProducesResponseType(typeof(IReadOnlyList<WorkflowSlaOverviewRow>), StatusCodes.Status200OK)]
    public async Task<IActionResult> Overview(CancellationToken cancellationToken) =>
        Ok(await _insight.GetOverviewAsync(cancellationToken));

    /// <summary>The workflow's SLA timers per request (response per stage, resolution) and the emails / SMS they sent.</summary>
    [HttpGet("{workflowId:guid}/report")]
    [ProducesResponseType(typeof(WorkflowSlaReportResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> Report(Guid workflowId, CancellationToken cancellationToken) =>
        Ok(await _insight.GetReportAsync(workflowId, cancellationToken));

    /// <summary>One request's SLA timeline: its timers (response per stage, resolution) and what they sent.</summary>
    [HttpGet("{workflowId:guid}/instances/{instanceId:guid}/report")]
    [ProducesResponseType(typeof(WorkflowSlaReportResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> InstanceReport(Guid workflowId, Guid instanceId, CancellationToken cancellationToken) =>
        Ok(await _insight.GetInstanceReportAsync(workflowId, instanceId, cancellationToken));

    /// <summary>Running and triggered SLA timers of the listed requests (at most 200), for the request list countdown.</summary>
    [HttpPost("live")]
    [ProducesResponseType(typeof(IReadOnlyList<WorkflowSlaLiveTimer>), StatusCodes.Status200OK)]
    public async Task<IActionResult> Live([FromBody] List<WorkflowSlaLiveRequest>? body, CancellationToken cancellationToken) =>
        Ok(await _insight.GetLiveAsync(body ?? [], cancellationToken));

    /// <summary>A ticket's SLA timers (with what each did) and its Advanced SLA evaluation.</summary>
    [HttpGet("{workflowId:guid}/instances/{instanceId:guid}/history")]
    [ProducesResponseType(typeof(WorkflowSlaHistoryResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> History(Guid workflowId, Guid instanceId, CancellationToken cancellationToken) =>
        Ok(await _insight.GetHistoryAsync(workflowId, instanceId, cancellationToken));
}
