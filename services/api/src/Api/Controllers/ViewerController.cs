using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Opens a document in the document viewer. The browser sends the file here (it is signed in); the API passes it to the viewer
/// with this environment's caller key and returns the file id and the file token. The browser then uses only that token.
/// </summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
[Route("api/viewer")]
public sealed class ViewerController : ControllerBase
{
    private readonly IViewerUploadClient _viewer;

    public ViewerController(IViewerUploadClient viewer) => _viewer = viewer;

    [HttpPost("upload")]
    [DisableRequestSizeLimit]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> Upload(IFormFile? document, CancellationToken cancellationToken)
    {
        if (document is null || document.Length == 0)
            return BadRequest(new { error = "No file received." });

        await using var stream = document.OpenReadStream();
        var reply = await _viewer.UploadAsync(stream, document.FileName, document.ContentType, cancellationToken);
        if (reply.Status != 200)
            return StatusCode(reply.Status, new { error = reply.Error });

        return Ok(new { fileId = reply.FileId, token = reply.Token, mode = reply.Mode });
    }
}
