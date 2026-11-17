using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// "Document Edit" on a ticket attachment: check whether the user may edit it, and save the
/// edited file back as the next version of the same attachment.
/// </summary>
[ApiController]
[Route("api/workflows/{workflowId:guid}/instances/{instanceId:guid}/attachments/{attachmentId:guid}")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class WorkflowAttachmentEditController : ControllerBase
{
    private readonly IWorkflowAttachmentEditService _attachmentEdit;
    private readonly IWorkflowAttachmentSignService _attachmentSign;
    private readonly ITenantProvider _tenantProvider;
    private readonly ILogger<WorkflowAttachmentEditController> _logger;

    public WorkflowAttachmentEditController(
        IWorkflowAttachmentEditService attachmentEdit,
        IWorkflowAttachmentSignService attachmentSign,
        ITenantProvider tenantProvider,
        ILogger<WorkflowAttachmentEditController> logger)
    {
        _attachmentEdit = attachmentEdit;
        _attachmentSign = attachmentSign;
        _tenantProvider = tenantProvider;
        _logger = logger;
    }

    /// <summary>Whether the signed-in user may sign this attachment now (Document e-Sign step option).</summary>
    [HttpGet("sign-access")]
    [ProducesResponseType(typeof(WorkflowAttachmentSignAccess), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetSignAccess(
        Guid workflowId, Guid instanceId, Guid attachmentId, CancellationToken cancellationToken)
    {
        var userId = GetCurrentUserId();
        if (_tenantProvider.GetTenantId() is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });
        try
        {
            return Ok(await _attachmentSign.GetSignAccessAsync(workflowId, instanceId, attachmentId, userId.Value, cancellationToken));
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return ToResult(ex);
        }
    }

    /// <summary>The attachment as a PDF to place the signature on (Word files are converted).</summary>
    [HttpGet("sign-document")]
    public async Task<IActionResult> GetSignDocument(
        Guid workflowId, Guid instanceId, Guid attachmentId, CancellationToken cancellationToken)
    {
        var tenantId = _tenantProvider.GetTenantId();
        var userId = GetCurrentUserId();
        if (tenantId is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });
        try
        {
            var (pdf, fileName) = await _attachmentSign.OpenSignDocumentAsync(
                tenantId.Value, workflowId, instanceId, attachmentId, userId.Value, cancellationToken);
            return File(pdf, "application/pdf", fileName);
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return ToResult(ex);
        }
    }

    /// <summary>
    /// Stamps the placed signatures and saves the signed PDF as the newest attachment.
    /// Body: { placements: [{ pageNumber, x, y, width, height, signatureImageBase64 }], expectedItemId }.
    /// </summary>
    [HttpPost("sign")]
    [Consumes("application/json")]
    [ProducesResponseType(typeof(WorkflowAttachmentReplaceResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Sign(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        [FromBody] SignAttachmentRequest body,
        CancellationToken cancellationToken)
    {
        var tenantId = _tenantProvider.GetTenantId();
        var userId = GetCurrentUserId();
        if (tenantId is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });
        try
        {
            var result = await _attachmentSign.SignAsync(
                tenantId.Value,
                workflowId,
                instanceId,
                attachmentId,
                body.Placements ?? new List<WorkflowAttachmentSignPlacement>(),
                body.ExpectedItemId,
                userId.Value,
                cancellationToken);
            return Ok(result);
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return ToResult(ex);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            _logger.LogWarning(ex, "Signing attachment {AttachmentId} failed.", attachmentId);
            return BadRequest(new { error = "The signed document could not be saved." });
        }
    }

    /// <summary>Whether the user must sign before acting at their current step of this request, and whether they did.</summary>
    [HttpGet("~/api/workflows/{workflowId:guid}/instances/{instanceId:guid}/sign-status")]
    [ProducesResponseType(typeof(WorkflowSignStatus), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetSignStatus(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        var userId = GetCurrentUserId();
        if (_tenantProvider.GetTenantId() is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });
        return Ok(await _attachmentSign.GetSignStatusAsync(workflowId, instanceId, userId.Value, cancellationToken));
    }

    public sealed record SignAttachmentRequest(List<WorkflowAttachmentSignPlacement>? Placements, Guid? ExpectedItemId);

    /// <summary>Whether the signed-in user may edit this attachment now, and why not.</summary>
    [HttpGet("edit-access")]
    [ProducesResponseType(typeof(WorkflowAttachmentEditAccess), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetEditAccess(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        CancellationToken cancellationToken)
    {
        var userId = GetCurrentUserId();
        if (_tenantProvider.GetTenantId() is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });

        try
        {
            var access = await _attachmentEdit.GetEditAccessAsync(
                workflowId, instanceId, attachmentId, userId.Value, cancellationToken);
            return Ok(access);
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return ToResult(ex);
        }
    }

    /// <summary>
    /// Save an edited attachment (multipart: file, optional expectedItemId = the item the editor
    /// opened). Stores it as the next version in the same folder and repoints the attachment.
    /// 409 when someone else saved the attachment in the meantime.
    /// </summary>
    [HttpPut("content")]
    [Consumes("multipart/form-data")]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    [ProducesResponseType(typeof(WorkflowAttachmentReplaceResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status403Forbidden)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> ReplaceContent(
        Guid workflowId,
        Guid instanceId,
        Guid attachmentId,
        IFormFile? file,
        [FromForm] Guid? expectedItemId,
        CancellationToken cancellationToken)
    {
        if (file == null || file.Length == 0)
            return BadRequest(new { error = "file is required." });

        var tenantId = _tenantProvider.GetTenantId();
        var userId = GetCurrentUserId();
        if (tenantId is null || userId is null)
            return BadRequest(new { error = "Tenant and authenticated user are required." });

        try
        {
            await using var stream = file.OpenReadStream();
            var result = await _attachmentEdit.ReplaceContentAsync(
                tenantId.Value,
                workflowId,
                instanceId,
                attachmentId,
                stream,
                file.FileName,
                file.ContentType,
                file.Length,
                expectedItemId,
                userId.Value,
                cancellationToken);
            return Ok(result);
        }
        catch (WorkflowAttachmentEditException ex)
        {
            return ToResult(ex);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or NotSupportedException)
        {
            _logger.LogWarning(ex, "Saving edited attachment {AttachmentId} failed.", attachmentId);
            return BadRequest(new { error = "The edited file could not be saved." });
        }
    }

    private IActionResult ToResult(WorkflowAttachmentEditException ex) => ex.Error switch
    {
        WorkflowAttachmentEditError.NotFound => NotFound(new { error = ex.Message }),
        WorkflowAttachmentEditError.Forbidden => StatusCode(StatusCodes.Status403Forbidden, new { error = ex.Message }),
        WorkflowAttachmentEditError.Conflict => Conflict(new { error = ex.Message }),
        _ => BadRequest(new { error = ex.Message })
    };

    private Guid? GetCurrentUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier)
                  ?? User.FindFirstValue("sub")
                  ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }
}
