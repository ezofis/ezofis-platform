using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Auto-saved drafts of new requests (portal New Submission). A user only ever sees and changes their own drafts.
/// The client picks the draft id and sends the version it last saved, so an older save can't overwrite a newer one.
/// </summary>
[ApiController]
[Route("api/workflow-request-drafts")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowRequestDraftsController : ControllerBase
{
    private readonly IWorkflowRequestDraftService _drafts;
    private readonly IWorkflowSecurityService _security;
    private readonly ICurrentUserProvider _currentUser;

    public WorkflowRequestDraftsController(
        IWorkflowRequestDraftService drafts,
        IWorkflowSecurityService security,
        ICurrentUserProvider currentUser)
    {
        _drafts = drafts;
        _security = security;
        _currentUser = currentUser;
    }

    /// <summary>The caller's unsubmitted drafts, newest first. Optional filters: workflow and portal.</summary>
    [HttpGet]
    [ProducesResponseType(typeof(IReadOnlyList<WorkflowRequestDraftSummary>), StatusCodes.Status200OK)]
    public async Task<IActionResult> List(
        [FromQuery] Guid? workflowId,
        [FromQuery] string? portalId,
        CancellationToken cancellationToken)
    {
        if (_currentUser.GetUserId() is not Guid userId)
            return Unauthorized();
        return Ok(await _drafts.ListAsync(userId, workflowId, portalId, cancellationToken));
    }

    /// <summary>One of the caller's drafts, with its saved form values.</summary>
    [HttpGet("{draftId:guid}")]
    [ProducesResponseType(typeof(WorkflowRequestDraft), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(Guid draftId, CancellationToken cancellationToken)
    {
        if (_currentUser.GetUserId() is not Guid userId)
            return Unauthorized();
        var draft = await _drafts.GetAsync(draftId, userId, cancellationToken);
        return draft is null ? NotFound() : Ok(draft);
    }

    /// <summary>
    /// Create (version 0) or update a draft. Returns the new version. 409 when the draft changed since that version
    /// (body carries <c>currentVersion</c>) or was already submitted.
    /// </summary>
    [HttpPut("{draftId:guid}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Save(
        Guid draftId,
        [FromBody] SaveWorkflowRequestDraftRequest request,
        CancellationToken cancellationToken)
    {
        if (_currentUser.GetUserId() is not Guid userId)
            return Unauthorized();
        if (request.WorkflowId == Guid.Empty)
            return BadRequest(new { error = "Workflow id is required." });
        if (request.Version < 0)
            return BadRequest(new { error = "Version must not be negative." });
        if (!await _security.CanAccessWorkflowAsync(request.WorkflowId, userId, cancellationToken))
            return NotFound();

        try
        {
            var result = await _drafts.SaveAsync(
                draftId, userId, request.WorkflowId, request.PortalId, request.Version, request.FormValues, cancellationToken);
            return result.Status switch
            {
                DraftSaveStatus.Saved => Ok(new { id = draftId, version = result.CurrentVersion }),
                DraftSaveStatus.VersionConflict => Conflict(new
                {
                    error = "This draft was changed somewhere else.",
                    currentVersion = result.CurrentVersion,
                }),
                DraftSaveStatus.AlreadySubmitted => Conflict(new
                {
                    error = "This draft was already submitted.",
                    currentVersion = result.CurrentVersion,
                }),
                _ => NotFound(),
            };
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Mark a draft submitted once its request was created. Safe to call again.</summary>
    [HttpPost("{draftId:guid}/submitted")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> MarkSubmitted(
        Guid draftId,
        [FromBody] MarkWorkflowRequestDraftSubmittedRequest? request,
        CancellationToken cancellationToken)
    {
        if (_currentUser.GetUserId() is not Guid userId)
            return Unauthorized();
        var ok = await _drafts.MarkSubmittedAsync(draftId, userId, request?.InstanceId, cancellationToken);
        return ok ? NoContent() : NotFound();
    }

    /// <summary>Delete one of the caller's unsubmitted drafts.</summary>
    [HttpDelete("{draftId:guid}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Delete(Guid draftId, CancellationToken cancellationToken)
    {
        if (_currentUser.GetUserId() is not Guid userId)
            return Unauthorized();
        return await _drafts.DeleteAsync(draftId, userId, cancellationToken) ? NoContent() : NotFound();
    }
}

public sealed record SaveWorkflowRequestDraftRequest(
    Guid WorkflowId,
    string? PortalId,
    int Version,
    JsonElement FormValues);

public sealed record MarkWorkflowRequestDraftSubmittedRequest(Guid? InstanceId);
