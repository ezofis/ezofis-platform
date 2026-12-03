using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Controllers;

/// <summary>Email one of your portal links to people. Signed-in internal users only.</summary>
[ApiController]
[Route("api/portal-json/share-link")]
[Authorize]
public sealed class PortalLinkShareController : ControllerBase
{
    private readonly IPortalLinkShareService _share;
    private readonly ITenantProvider _tenant;

    public PortalLinkShareController(IPortalLinkShareService share, ITenantProvider tenant)
    {
        _share = share;
        _tenant = tenant;
    }

    /// <summary>Send the link of the caller's own portal to the given email addresses.</summary>
    [HttpPost]
    [ProducesResponseType(typeof(PortalLinkShareResult), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> Share(
        [FromBody] SharePortalLinkApiRequest request,
        CancellationToken cancellationToken)
    {
        var tenantId = _tenant.GetTenantId();
        var userId = PortalJsonController.CallerUserId(User);
        if (tenantId is null || tenantId == Guid.Empty || userId is null)
            return Unauthorized(new { error = "Sign in to share a portal link." });
        if (PortalJsonController.IsExternalUser(User))
            return StatusCode(StatusCodes.Status403Forbidden, new { error = "Portal guests cannot share portal links." });

        try
        {
            var result = await _share.ShareAsync(
                new PortalLinkShareRequest(
                    tenantId.Value,
                    userId.Value,
                    request.PortalId,
                    request.Recipients ?? [],
                    request.Message,
                    User.FindFirstValue("name") ?? User.FindFirstValue(ClaimTypes.Name),
                    User.FindFirstValue("email") ?? User.FindFirstValue(ClaimTypes.Email)),
                cancellationToken);

            if (result.Sent.Count == 0)
                return StatusCode(StatusCodes.Status502BadGateway, new { error = "The email could not be sent. Try again later." });
            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (KeyNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (PortalLinkShareLimitException ex)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests, new { error = ex.Message });
        }
        catch (PortalLinkMailNotConfiguredException ex)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = ex.Message });
        }
    }
}

public sealed record SharePortalLinkApiRequest(long PortalId, string[]? Recipients, string? Message = null);
