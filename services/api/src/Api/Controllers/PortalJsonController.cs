using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using System.Security.Claims;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Portal UI JSON in the catalog DB, per tenant + user. Reading stays open, because the public portal page loads its
/// settings from the ids in the portal link. Saving needs sign-in, and the tenant and user always come from the sign-in,
/// never from the request (before, anyone could overwrite any user's portal by sending other ids).
/// </summary>
[ApiController]
[Route("api/portal-json")]
[Authorize]
public sealed class PortalJsonController : ControllerBase
{
    private readonly IPortalJsonService _portalJson;
    private readonly ITenantProvider _tenant;

    public PortalJsonController(IPortalJsonService portalJson, ITenantProvider tenant)
    {
        _portalJson = portalJson;
        _tenant = tenant;
    }

    /// <summary>
    /// Save / upsert portal JSON in catalog DB for the given tenant + user.
    /// </summary>
    [HttpPost]
    [HttpPut]
    [ProducesResponseType(typeof(PortalJsonSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> Save(
        [FromBody] SavePortalJsonApiRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = _tenant.GetTenantId();
        var userId = CallerUserId(User);
        if (tenantId is null || tenantId == Guid.Empty || userId is null)
            return Unauthorized(new { error = "Sign in to save portal settings." });
        if (IsExternalUser(User))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Portal guests cannot change portal settings." });
        // Ids in the body are ignored on purpose: a caller only ever saves their own portal settings.

        try
        {
            var saved = await _portalJson.SaveAsync(
                new SavePortalJsonRequest(tenantId.Value, userId.Value, request.PortalJson ?? "{}"),
                cancellationToken);
            return Ok(saved);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    /// <summary>Get saved portal JSON from catalog DB for the given tenant + user (open: the public portal page reads it).</summary>
    [HttpGet]
    [AllowAnonymous]
    [ProducesResponseType(typeof(PortalJsonSnapshotDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(
        [FromQuery] Guid tenantId,
        [FromQuery] Guid userId,
        CancellationToken cancellationToken)
    {
        if (tenantId == Guid.Empty)
            return BadRequest(new { error = "tenantId is required." });
        if (userId == Guid.Empty)
            return BadRequest(new { error = "userId is required." });

        var snapshot = await _portalJson.GetForUserAsync(tenantId, userId, cancellationToken);
        if (snapshot == null)
            return NotFound(new { error = "No portal JSON found for this tenant and user." });

        return Ok(snapshot);
    }

    internal static Guid? CallerUserId(ClaimsPrincipal user)
    {
        var sub = user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub") ?? user.FindFirstValue("userId");
        return Guid.TryParse(sub, out var id) ? id : null;
    }

    internal static bool IsExternalUser(ClaimsPrincipal user) =>
        user.Claims.Any(c => (c.Type == ClaimTypes.Role || c.Type == "role")
                             && string.Equals(c.Value, "ExternalUser", StringComparison.OrdinalIgnoreCase));
}

public sealed record SavePortalJsonApiRequest(
    Guid TenantId,
    Guid UserId,
    string? PortalJson = null);
