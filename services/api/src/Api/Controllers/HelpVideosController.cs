using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Help videos for the settings wizards. The video container is private; signed-in users get a short-lived,
/// read-only link to one video (GET api/help-videos/{fileName}/link).
/// </summary>
[ApiController]
[Route("api/help-videos")]
[Authorize]
public sealed class HelpVideosController : ControllerBase
{
    private readonly HelpVideoLinkService _links;

    public HelpVideosController(HelpVideoLinkService links) => _links = links;

    public sealed record HelpVideoLinkResponse(string Url, DateTimeOffset ExpiresAtUtc);

    [HttpGet("{fileName}/link")]
    [ProducesResponseType(typeof(HelpVideoLinkResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status503ServiceUnavailable)]
    public async Task<IActionResult> GetLink(string fileName, CancellationToken cancellationToken)
    {
        var result = await _links.CreateLinkAsync(fileName, cancellationToken);
        Response.Headers.CacheControl = "no-store";
        return result.Outcome switch
        {
            HelpVideoLinkService.Outcome.Ok =>
                Ok(new HelpVideoLinkResponse(result.Url!.ToString(), result.ExpiresAtUtc!.Value)),
            HelpVideoLinkService.Outcome.InvalidName =>
                BadRequest(new { error = "Unknown help video." }),
            HelpVideoLinkService.Outcome.NotFound =>
                NotFound(new { error = "This help video is not available yet." }),
            _ => StatusCode(StatusCodes.Status503ServiceUnavailable,
                new { error = "Help videos are not set up on this server." }),
        };
    }
}
