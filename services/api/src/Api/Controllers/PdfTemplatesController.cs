using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Files;
using SaaSApp.Api.Services.Mcp;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// PDF template library for the Document Generator block: templates designed in
/// Settings → PDF Templates or saved from a workflow, listed and picked per tenant.
/// </summary>
[ApiController]
[Route("api/pdf-templates")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class PdfTemplatesController : ControllerBase
{
    private readonly IPdfTemplateService _templates;
    private readonly ITenantProvider _tenantProvider;

    public PdfTemplatesController(IPdfTemplateService templates, ITenantProvider tenantProvider)
    {
        _templates = templates;
        _tenantProvider = tenantProvider;
    }

    [HttpGet]
    [ProducesResponseType(typeof(IReadOnlyList<PdfTemplateSummaryDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> List(CancellationToken cancellationToken) =>
        Ok(await _templates.ListAsync(RequireTenantId(), cancellationToken));

    [HttpGet("{id:guid}")]
    [ProducesResponseType(typeof(PdfTemplateDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(Guid id, CancellationToken cancellationToken)
    {
        var result = await _templates.GetAsync(RequireTenantId(), id, cancellationToken);
        if (result is null)
            return NotFound();
        ContentEtag.Set(this, ContentEtagViews.Of(result));
        return Ok(result);
    }

    [HttpPost]
    [ProducesResponseType(typeof(PdfTemplateDto), StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Create([FromBody] PdfTemplateRequest? body, CancellationToken cancellationToken)
    {
        if (body is null)
            return BadRequest(new { error = "Request body is required." });
        try
        {
            var result = await _templates.CreateAsync(RequireTenantId(), UserName(), body.ToDto(), cancellationToken);
            return CreatedAtAction(nameof(Get), new { id = result.Id }, result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPut("{id:guid}")]
    [ProducesResponseType(typeof(PdfTemplateDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Update(Guid id, [FromBody] PdfTemplateRequest? body, CancellationToken cancellationToken)
    {
        if (body is null)
            return BadRequest(new { error = "Request body is required." });
        try
        {
            // Optional If-Match with the ETag of GET: 409 stale_etag when the template changed since.
            var ifMatch = ContentEtag.IfMatch(this);
            using var gate = ifMatch is null ? null : await ContentEtag.LockAsync($"pdf-template:{RequireTenantId()}:{id}", cancellationToken);
            if (ifMatch is not null && await _templates.GetAsync(RequireTenantId(), id, cancellationToken) is { } current
                && ContentEtag.Stale(ifMatch, ContentEtagViews.Of(current)) is { } stale)
                return stale;

            var result = await _templates.UpdateAsync(RequireTenantId(), id, UserName(), body.ToDto(), cancellationToken);
            if (result is null)
                return NotFound();
            ContentEtag.Set(this, ContentEtagViews.Of(result));
            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>
    /// Make a PDF from a template and your values. The answer carries a signed download link (15 minutes), never the file.
    /// </summary>
    [HttpPost("{id:guid}/generate")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Generate(
        Guid id, [FromBody] GeneratePdfRequest? body, [FromServices] PdfGenerationService generator, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        if (!Guid.TryParse(raw, out var userId) || userId == Guid.Empty)
            return Unauthorized(new { error = "unauthorized", message = "Sign in first." });
        var template = await _templates.GetAsync(tenantId, id, cancellationToken);
        if (template is null)
            return NotFound(new { error = "not_found", message = "No such PDF template." });

        var outcome = await generator.GenerateAsync(
            tenantId, userId, McpCallContext.From(HttpContext) is not null, template, body ?? new GeneratePdfRequest(null, null),
            $"{Request.Scheme}://{Request.Host}", cancellationToken);
        return StatusCode(outcome.Status, outcome.Body);
    }

    [HttpDelete("{id:guid}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken cancellationToken) =>
        await _templates.DeleteAsync(RequireTenantId(), id, cancellationToken) ? NoContent() : NotFound();

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId() ?? throw new InvalidOperationException("X-Tenant-Id header is required.");

    private string? UserName() =>
        User.FindFirstValue("email")
        ?? User.FindFirstValue(ClaimTypes.Email)
        ?? User.FindFirstValue(ClaimTypes.Name)
        ?? User.FindFirstValue("name");
}

public sealed record PdfTemplateRequest(string? Name, string? Description, string? TemplateJson)
{
    public PdfTemplateUpsertDto ToDto() => new(Name ?? "", Description, TemplateJson ?? "");
}
