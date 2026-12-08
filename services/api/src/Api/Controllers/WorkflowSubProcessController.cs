using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Sub-workflow links between requests. Routes keep the V5 paths the web app already calls;
/// ids are V6 GUIDs (a process id is the workflow instance id).
/// </summary>
[ApiController]
[Route("api/workflow")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowSubProcessController : ControllerBase
{
    private const int MaxBatchSize = 100;

    private readonly IWorkflowSubProcessService _subProcesses;
    private readonly ITenantProvider _tenantProvider;

    public WorkflowSubProcessController(IWorkflowSubProcessService subProcesses, ITenantProvider tenantProvider)
    {
        _subProcesses = subProcesses;
        _tenantProvider = tenantProvider;
    }

    /// <summary>
    /// Starts the missing sub-requests for a step's "Start a sub-workflow for each table row" setting.
    /// Safe to call again: rows that already started one are skipped.
    /// </summary>
    [HttpPost("rowSubWorkflows/{workflowId:guid}/{processId:guid}")]
    [ProducesResponseType(typeof(WorkflowRowSubWorkflowResult), StatusCodes.Status200OK)]
    public async Task<IActionResult> StartRowSubWorkflows(
        Guid workflowId,
        Guid processId,
        [FromQuery] string? blockId,
        [FromServices] IWorkflowRowSubWorkflowService rowSubWorkflows,
        CancellationToken cancellationToken)
    {
        var result = await rowSubWorkflows.RunAsync(
            RequireTenantId(), RequireUserId(), workflowId, processId, blockId, cancellationToken);
        return Ok(result);
    }

    /// <summary>Same as above when only the request id is known (after an action).</summary>
    [HttpPost("rowSubWorkflows/{processId:guid}")]
    [ProducesResponseType(typeof(WorkflowRowSubWorkflowResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> StartRowSubWorkflowsForRequest(
        Guid processId,
        [FromQuery] string? blockId,
        [FromServices] IWorkflowRepository workflows,
        [FromServices] IWorkflowRowSubWorkflowService rowSubWorkflows,
        CancellationToken cancellationToken)
    {
        var instance = await workflows.GetInstanceByIdAsync(processId, cancellationToken);
        if (instance is null)
            return NotFound(new { error = "Request not found." });
        var result = await rowSubWorkflows.RunAsync(
            RequireTenantId(), RequireUserId(), instance.WorkflowId, processId, blockId, cancellationToken);
        return Ok(result);
    }

    /// <summary>Children of a request.</summary>
    [HttpGet("subWorkflow/{workflowId:guid}/{processId:guid}")]
    [ProducesResponseType(typeof(IReadOnlyList<WorkflowSubProcessRowDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetChildren(Guid workflowId, Guid processId, CancellationToken cancellationToken)
    {
        var rows = await _subProcesses.GetChildrenAsync(RequireTenantId(), RequireUserId(), workflowId, processId, cancellationToken);
        return Ok(rows);
    }

    /// <summary>Children of many requests of one workflow (the inbox list), keyed by parent process id.</summary>
    [HttpPost("subWorkflow/{workflowId:guid}/batch")]
    [ProducesResponseType(typeof(IReadOnlyDictionary<Guid, IReadOnlyList<WorkflowSubProcessRowDto>>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> GetChildrenBatch(
        Guid workflowId, [FromBody] WorkflowSubProcessBatchRequest? body, CancellationToken cancellationToken)
    {
        var ids = body?.ProcessIds?.Where(id => id != Guid.Empty).Distinct().ToList() ?? [];
        if (ids.Count > MaxBatchSize)
            return BadRequest(new { error = $"At most {MaxBatchSize} process ids per request." });

        var rows = await _subProcesses.GetChildrenBatchAsync(RequireTenantId(), RequireUserId(), workflowId, ids, cancellationToken);
        return Ok(rows);
    }

    /// <summary>Parent of a request: a list of zero or one, as in V5.</summary>
    [HttpGet("getDetailsforMainworkflow/{workflowId:guid}/{processId:guid}")]
    [ProducesResponseType(typeof(IReadOnlyList<WorkflowMainProcessDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetParent(Guid workflowId, Guid processId, CancellationToken cancellationToken)
    {
        var rows = await _subProcesses.GetParentAsync(RequireTenantId(), RequireUserId(), workflowId, processId, cancellationToken);
        return Ok(rows);
    }

    /// <summary>Links a child request to its parent.</summary>
    [HttpPost("postSubWorkflow")]
    [ProducesResponseType(typeof(WorkflowSubProcessLinkDto), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Link([FromBody] WorkflowSubProcessLinkDto? body, CancellationToken cancellationToken)
    {
        if (body is null)
            return BadRequest(new { error = "Request body is required." });

        try
        {
            var link = await _subProcesses.LinkAsync(RequireTenantId(), RequireUserId(), body, cancellationToken);
            return StatusCode(StatusCodes.Status201Created, link);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (UnauthorizedAccessException ex)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { error = ex.Message });
        }
        catch (KeyNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            return Conflict(new { error = ex.Message });
        }
    }

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("X-Tenant-Id header is required.");

    private Guid RequireUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue("sub")
            ?? User.FindFirstValue("userId");
        return Guid.TryParse(raw, out var id) ? id : throw new InvalidOperationException("User id is required.");
    }
}

/// <summary>Body of the list-level children lookup.</summary>
public sealed record WorkflowSubProcessBatchRequest(IReadOnlyList<Guid>? ProcessIds);
