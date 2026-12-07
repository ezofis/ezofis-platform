using System.Security.Claims;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Design;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Step-level workflow design (contracts/workflows/design-api.md): read a workflow as plain steps, change one thing at a time, check it and try a
/// sample request. Every write needs the etag that was read (<c>If-Match</c>); a stale one is 409 <c>stale_etag</c>. Answers are snake_case.
/// </summary>
[ApiController]
[Route("api/workflows")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowDesignController : ControllerBase
{
    private readonly IWorkflowDesignService _design;

    public WorkflowDesignController(IWorkflowDesignService design) => _design = design;

    /// <summary>The step types, their ways out and the settings each accepts.</summary>
    [HttpGet("design/step-types")]
    public IActionResult StepTypes() => Json(200, WorkflowStepTypes.Catalogue());

    /// <summary>Create a draft workflow with a start and an end step.</summary>
    [HttpPost("design")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> New([FromBody] DesignNewWorkflowRequest request, CancellationToken cancellationToken)
    {
        var userId = UserId();
        return userId == null ? Unauthorized() : Reply(await _design.NewAsync(request, userId.Value, cancellationToken));
    }

    /// <summary>The workflow as steps, ways out and assignees, with its etag and open issues.</summary>
    [HttpGet("{workflowId:guid}/design")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Get(Guid workflowId, CancellationToken cancellationToken) =>
        Reply(await _design.GetAsync(workflowId, cancellationToken));

    [HttpPost("{workflowId:guid}/design/steps")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> AddStep(Guid workflowId, [FromBody] DesignStepAddRequest request, CancellationToken cancellationToken) =>
        Reply(await _design.AddStepAsync(workflowId, IfMatch, request, cancellationToken));

    [HttpPatch("{workflowId:guid}/design/steps/{stepId}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> UpdateStep(Guid workflowId, string stepId, [FromBody] DesignStepUpdateRequest request, CancellationToken cancellationToken) =>
        Reply(await _design.UpdateStepAsync(workflowId, IfMatch, stepId, request, cancellationToken));

    /// <summary>Remove a step. With <c>reconnect</c> (the default) what led to it goes on to where its main way out went.</summary>
    [HttpDelete("{workflowId:guid}/design/steps/{stepId}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> RemoveStep(Guid workflowId, string stepId, [FromQuery] bool reconnect = true, CancellationToken cancellationToken = default) =>
        Reply(await _design.RemoveStepAsync(workflowId, IfMatch, stepId, reconnect, cancellationToken));

    [HttpPost("{workflowId:guid}/design/steps/{stepId}/move")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> MoveStep(Guid workflowId, string stepId, [FromBody] DesignStepMoveRequest request, CancellationToken cancellationToken) =>
        Reply(await _design.MoveStepAsync(workflowId, IfMatch, stepId, request, cancellationToken));

    /// <summary>Connect a way out of one step to another step; a way out already connected is moved.</summary>
    [HttpPost("{workflowId:guid}/design/connections")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Connect(Guid workflowId, [FromBody] DesignConnectRequest request, CancellationToken cancellationToken) =>
        Reply(await _design.ConnectAsync(workflowId, IfMatch, request, cancellationToken));

    [HttpDelete("{workflowId:guid}/design/connections/{connectionId}")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Disconnect(Guid workflowId, string connectionId, CancellationToken cancellationToken) =>
        Reply(await _design.DisconnectAsync(workflowId, IfMatch, connectionId, cancellationToken));

    [HttpPut("{workflowId:guid}/design/steps/{stepId}/assignees")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> SetAssignees(Guid workflowId, string stepId, [FromBody] DesignAssigneesRequest request, CancellationToken cancellationToken) =>
        Reply(await _design.SetAssigneesAsync(workflowId, IfMatch, stepId, request, cancellationToken));

    /// <summary>Check the workflow, optionally with changes applied in memory. Stores nothing.</summary>
    [HttpPost("{workflowId:guid}/design/validate")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Validate(Guid workflowId, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Allow)] DesignValidateRequest? request, CancellationToken cancellationToken) =>
        Reply(await _design.ValidateAsync(workflowId, request, cancellationToken));

    /// <summary>The path a sample request would take. Creates nothing.</summary>
    [HttpPost("{workflowId:guid}/design/preview")]
    [Authorize(Policy = AuthorizationPolicies.Admin)]
    public async Task<IActionResult> Preview(Guid workflowId, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Allow)] DesignPreviewRequest? request, CancellationToken cancellationToken) =>
        Reply(await _design.PreviewAsync(workflowId, request, cancellationToken));

    private Guid? UserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    private string? IfMatch => HttpContext?.Request.Headers.IfMatch.ToString();

    private IActionResult Reply(DesignResult result)
    {
        if (result.ETag != null && HttpContext != null)
            Response.Headers.ETag = $"\"{result.ETag}\"";
        return Json(result.Status, result.Body);
    }

    private static ContentResult Json(int status, JsonObject body) =>
        new() { StatusCode = status, ContentType = "application/json; charset=utf-8", Content = body.ToJsonString() };
}
