using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Services.Files;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// N-05: routes that read a file (<c>doc_classify</c>, <c>doc_ocr_extract</c>) take one <c>upload_ids</c> entry, a finished
/// staged upload of the caller (slice S5), instead of a multipart file. The upload is used up only after the route
/// succeeded, so a failed call can be retried with the same id.
/// </summary>
internal static class StagedUploadInput
{
    internal static IActionResult Problem(int status, string error, string message) =>
        new ObjectResult(new { error, message }) { StatusCode = status };

    /// <summary>The one staged upload named in <paramref name="uploadIds"/>, or the answer to send instead.</summary>
    internal static async Task<(StagedUpload? Upload, IActionResult? Error)> ResolveAsync(
        IStagedUploads? staged,
        IReadOnlyList<Guid>? uploadIds,
        Guid tenantId,
        string? connection,
        Guid? userId,
        CancellationToken ct)
    {
        var ids = (uploadIds ?? []).Where(id => id != Guid.Empty).Distinct().ToList();
        if (ids.Count != 1)
            return (null, Problem(StatusCodes.Status422UnprocessableEntity, "invalid", "Send exactly one upload id in upload_ids."));
        if (staged is null || string.IsNullOrEmpty(connection))
            return (null, Problem(StatusCodes.Status503ServiceUnavailable, "unavailable", "Uploads are not available right now."));
        if (userId is not Guid user)
            return (null, Problem(StatusCodes.Status403Forbidden, "forbidden", "Only a signed-in person can use an upload."));

        var (upload, error) = await staged.OpenStagedUploadAsync(tenantId, connection, user, ids[0], ct);
        return error is not null ? (null, new ObjectResult(error.Body) { StatusCode = error.Status }) : (upload, null);
    }

    /// <summary>Uses the upload up after the route succeeded (<c>usedBy</c> = the tool name).</summary>
    internal static async Task MarkUsedAsync(IStagedUploads staged, Guid tenantId, string connection, StagedUpload upload, string usedBy, CancellationToken ct) =>
        await staged.MarkStagedUploadUsedAsync(tenantId, connection, upload.UploadId, usedBy, ct);
}
