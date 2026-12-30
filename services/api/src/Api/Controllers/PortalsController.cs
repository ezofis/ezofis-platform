using System.Security.Claims;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Portals;
using SaaSApp.MultiTenancy;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Portals (design 9.3). Building is Admin only. The tenant and the person always come from the sign-in. The one
/// anonymous route, <c>GET /api/portals/public</c>, returns a single published portal for the public page. Every change
/// needs the ETag that was read (<c>If-Match</c>).
/// </summary>
[ApiController]
[Route("api/portals")]
[Authorize(Policy = AuthorizationPolicies.Admin)]
public sealed class PortalsController : ControllerBase
{
    private readonly PortalService _portals;
    private readonly IPortalWorkflowLookup _workflows;
    private readonly ITenantProvider _tenant;

    public PortalsController(PortalService portals, IPortalWorkflowLookup workflows, ITenantProvider tenant)
    {
        _portals = portals;
        _workflows = workflows;
        _tenant = tenant;
    }

    /// <summary>The organization's portals; <c>mine=true</c> only your own. <c>include=record</c> adds the editor's settings.</summary>
    [HttpGet]
    public Task<IActionResult> List([FromQuery] bool mine, [FromQuery] string? include, CancellationToken ct) =>
        Run(actor => _portals.ListAsync(actor, mine, include == "record", ct));

    [HttpGet("page-kinds")]
    public IActionResult PageKinds() => Ok(PortalService.PageKinds());

    /// <summary>One published portal, without sign-in: the public page reads it with the key (or the ids) in the portal link.</summary>
    [HttpGet("public")]
    [AllowAnonymous]
    public async Task<IActionResult> Public([FromQuery] Guid tenantId, [FromQuery] Guid? userId, [FromQuery] long portalId,
        [FromQuery] string? preview, [FromQuery] Guid? key, CancellationToken ct)
    {
        var portal = key is { } given
            ? await _portals.GetPublicByKeyAsync(given, preview, ct)
            : await _portals.GetPublicAsync(tenantId, userId, portalId, preview, ct);
        return portal == null ? NotFound(new { error = "not_found", message = "Portal not found." }) : Ok(portal);
    }

    [HttpGet("{id:guid}")]
    public Task<IActionResult> Get(Guid id, CancellationToken ct) => Run(actor => _portals.GetAsync(actor, id, _workflows, ct));

    /// <summary>Creates a draft.</summary>
    [HttpPost]
    public Task<IActionResult> Create([FromBody] PortalCreateRequest body, CancellationToken ct) =>
        Run(actor => _portals.CreateAsync(actor, body, ct), StatusCodes.Status201Created);

    [HttpPatch("{id:guid}")]
    public Task<IActionResult> Update(Guid id, [FromBody] PortalUpdateRequest body, CancellationToken ct) =>
        Run(actor => _portals.UpdateAsync(actor, id, IfMatch, body, ct));

    [HttpDelete("{id:guid}")]
    public Task<IActionResult> Delete(Guid id, CancellationToken ct) =>
        Run(async actor =>
        {
            await _portals.DeleteAsync(actor, id, IfMatch, ct);
            return new JsonObject { ["deleted"] = true };
        });

    [HttpPost("{id:guid}/pages")]
    public Task<IActionResult> AddPage(Guid id, [FromBody] PortalPageRequest body, CancellationToken ct) =>
        Run(actor => WithIssues(actor, id, _portals.AddPageAsync(actor, id, IfMatch, body, _workflows, ct), ct));

    [HttpPatch("{id:guid}/pages/{pageId}")]
    public Task<IActionResult> UpdatePage(Guid id, string pageId, [FromBody] PortalPageRequest body, CancellationToken ct) =>
        Run(actor => WithIssues(actor, id, _portals.UpdatePageAsync(actor, id, pageId, IfMatch, body, ct), ct));

    [HttpDelete("{id:guid}/pages/{pageId}")]
    public Task<IActionResult> RemovePage(Guid id, string pageId, CancellationToken ct) =>
        Run(actor => WithIssues(actor, id, _portals.RemovePageAsync(actor, id, pageId, IfMatch, ct), ct));

    [HttpPost("{id:guid}/pages/{pageId}/move")]
    public Task<IActionResult> MovePage(Guid id, string pageId, [FromBody] PortalPageRequest body, CancellationToken ct) =>
        Run(actor => WithIssues(actor, id, _portals.MovePageAsync(actor, id, pageId, IfMatch, body, ct), ct));

    /// <summary>Stores nothing.</summary>
    [HttpPost("{id:guid}/validate")]
    public Task<IActionResult> Validate(Guid id, CancellationToken ct) => Run(actor => _portals.ValidateAsync(actor, id, _workflows, ct));

    /// <summary>A link that shows the portal, published or not, for one hour. Stores nothing.</summary>
    [HttpPost("{id:guid}/preview-link")]
    public Task<IActionResult> PreviewLink(Guid id, CancellationToken ct) => Run(actor => _portals.PreviewLinkAsync(actor, id, ct));

    [HttpPost("{id:guid}/publish")]
    public Task<IActionResult> Publish(Guid id, [FromQuery(Name = "allow_issues")] bool allowIssues, CancellationToken ct) =>
        Run(actor => _portals.PublishAsync(actor, id, IfMatch, allowIssues, _workflows, ct));

    [HttpPost("{id:guid}/unpublish")]
    public Task<IActionResult> Unpublish(Guid id, CancellationToken ct) => Run(actor => _portals.UnpublishAsync(actor, id, IfMatch, ct));

    private string? IfMatch => Request.Headers.IfMatch.FirstOrDefault();

    /// <summary>A page change also answers what is now wrong with the portal.</summary>
    private async Task<JsonObject> WithIssues(PortalActor actor, Guid id, Task<JsonObject> change, CancellationToken ct)
    {
        var answer = await change;
        answer["issues"] = (await _portals.ValidateAsync(actor, id, _workflows, ct))["issues"]!.DeepClone();
        return answer;
    }

    private async Task<IActionResult> Run(Func<PortalActor, Task<JsonObject>> action, int status = StatusCodes.Status200OK)
    {
        var tenantId = _tenant.GetTenantId();
        var userId = User.CallerUserId();
        if (tenantId is null || tenantId == Guid.Empty || userId is null)
            return Unauthorized(new { error = "unauthorized", message = "Sign in to manage portals." });

        try
        {
            var answer = await action(new PortalActor(tenantId.Value, userId.Value, User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)));
            if (answer["etag"] is { } etag)
                Response.Headers.ETag = $"\"{etag}\"";
            return StatusCode(status, answer);
        }
        catch (PortalException ex)
        {
            var body = new JsonObject { ["error"] = ex.Code, ["message"] = ex.Message };
            if (ex.Issues != null)
                body["issues"] = ex.Issues.DeepClone();
            return StatusCode(ex.Status, body);
        }
    }
}

/// <summary>
/// The signed-in member's own published portals, for sharing a link from a request. A separate controller because a
/// method-level policy would be added to the Admin one above, not replace it.
/// </summary>
[ApiController]
[Route("api/portals/links")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
public sealed class PortalLinksController(PortalService portals, ITenantProvider tenant) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Links(CancellationToken ct)
    {
        var tenantId = tenant.GetTenantId();
        var userId = User.CallerUserId();
        if (tenantId is null || tenantId == Guid.Empty || userId is null)
            return Unauthorized(new { error = "unauthorized", message = "Sign in to see your portal links." });
        if (User.IsPortalGuest())
            return Forbid();
        return Ok(await portals.LinksAsync(new PortalActor(tenantId.Value, userId.Value, null), ct));
    }
}
