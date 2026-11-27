using System.Text.Json;
using System.Text.Json.Serialization;

namespace SaaSApp.Api.Services.Files;

/// <summary>
/// The person calling a files route, resolved by the controller: organization (and its database), person, whether they are
/// an administrator, and how they came (<c>via MCP (client, key …)</c>) for logs.
/// </summary>
public sealed record FilesCaller(Guid TenantId, string Connection, Guid UserId, string? Email, bool IsAdmin, string? Via);

/// <summary>An answer of the files services: HTTP status and JSON body (<c>{error, message}</c> for errors, design 10.1).</summary>
public sealed record FilesOutcome(int Status, object Body)
{
    public static FilesOutcome Ok(object body) => new(StatusCodes.Status200OK, body);
    public static FilesOutcome Created(object body) => new(StatusCodes.Status201Created, body);

    public static FilesOutcome Error(int status, string error, string message, object? extra = null) =>
        new(status, extra is null ? new ErrorBody(error, message) : new ErrorBodyWith(error, message, extra));

    public static FilesOutcome NotFound() => Error(StatusCodes.Status404NotFound, "not_found", "No such upload.");
    public static FilesOutcome Invalid(string message) => Error(StatusCodes.Status422UnprocessableEntity, "invalid", message);
    public static FilesOutcome Forbidden(string message) => Error(StatusCodes.Status403Forbidden, "forbidden", message);

    public bool IsSuccess => Status is >= 200 and < 300;

    public sealed record ErrorBody([property: JsonPropertyName("error")] string Error, [property: JsonPropertyName("message")] string Message);

    public sealed record ErrorBodyWith(
        [property: JsonPropertyName("error")] string Error,
        [property: JsonPropertyName("message")] string Message,
        [property: JsonPropertyName("details")] object Details);
}

/// <summary>Body of <c>POST /api/files/uploads</c>.</summary>
public sealed class StartUploadRequest
{
    [JsonPropertyName("file_name")] public string? FileName { get; set; }
    [JsonPropertyName("size_bytes")] public long? SizeBytes { get; set; }
    [JsonPropertyName("content_type")] public string? ContentType { get; set; }
    [JsonPropertyName("sha256")] public string? Sha256 { get; set; }
    [JsonPropertyName("purpose")] public string? Purpose { get; set; }
}

/// <summary>Body of <c>POST /api/files/uploads/{id}/finish</c>.</summary>
public sealed class FinishUploadRequest
{
    /// <summary>Where the file goes: <c>{kind: "repository", repository_id, metadata?}</c>, <c>{kind: "staged"}</c>, … (design 7.4).</summary>
    [JsonPropertyName("target")] public JsonElement? Target { get; set; }

    /// <summary>
    /// Set by the MCP server only after the person confirmed (design 5.4): finishing into a target others see at once
    /// (a request's attachments, a form's entries, outside storage) is refused with <c>409 target_is_live</c> without it.
    /// </summary>
    [JsonPropertyName("confirm_live")] public bool? ConfirmLive { get; set; }
}

/// <summary>Body of <c>POST /api/files/download-links</c>.</summary>
public sealed class DownloadLinkRequest
{
    /// <summary><c>{kind: "document", repository_id, item_id}</c> or <c>{kind: "request_attachment", workflow_id, request_id, attachment_id}</c>.</summary>
    [JsonPropertyName("target")] public JsonElement? Target { get; set; }
}

/// <summary>The uploaded file being finished: its declared name and type, size, and the bytes.</summary>
public sealed record UploadedFile(Guid UploadId, string FileName, string ContentType, long SizeBytes, Stream Content);

/// <summary>What filing an upload into its target gave: a body for the answer, or a refusal from the target's own rules.</summary>
public sealed record FinishResult(Dictionary<string, object?>? Body, FilesOutcome? Refusal)
{
    public static FinishResult Done(Dictionary<string, object?> body) => new(body, null);
    public static FinishResult Refused(FilesOutcome refusal) => new(null, refusal);
}

/// <summary>
/// Files an upload into its target by calling the service the web app's own upload route uses, with that service's checks
/// (repository folder security, the request's attachment rules, form access, Agent Builder actions).
/// </summary>
public interface IUploadTargetFinisher
{
    Task<FinishResult> FinishAsync(FilesCaller caller, string kind, JsonElement target, UploadedFile file, CancellationToken ct);
}

/// <summary>
/// A finished staged upload (target <c>staged</c>, purposes <c>request_start</c> and <c>ocr</c>), for routes that take
/// <c>upload_ids</c> instead of a multipart file (design N-05: <c>request_start</c>, <c>doc_classify</c>, <c>doc_ocr_extract</c>).
/// </summary>
public sealed record StagedUpload(Guid UploadId, string FileName, string ContentType, long SizeBytes, string? Sha256, Func<CancellationToken, Task<Stream>> OpenAsync);

/// <summary>
/// For S8 (Documents, Requests): turn an <c>upload_id</c> the caller sent into the file. Only the person who uploaded it,
/// only in their organization, only after <c>file_upload_finish {target: {kind: "staged"}}</c>, and only once.
/// </summary>
public interface IStagedUploads
{
    /// <summary>
    /// The finished staged upload <paramref name="uploadId"/> of <paramref name="userId"/> in the tenant whose database is
    /// <paramref name="connection"/>, or an error outcome (404 not_found, 409 upload_not_finished / upload_used / upload_expired).
    /// Does not use it up: call <see cref="MarkStagedUploadUsedAsync"/> once the route has stored the file.
    /// </summary>
    Task<(StagedUpload? Upload, FilesOutcome? Error)> OpenStagedUploadAsync(
        Guid tenantId, string connection, Guid userId, Guid uploadId, CancellationToken ct);

    /// <summary>Marks the staged upload as used by <paramref name="usedBy"/> (e.g. <c>request_start</c>). False when it was already used.</summary>
    Task<bool> MarkStagedUploadUsedAsync(Guid tenantId, string connection, Guid uploadId, string usedBy, CancellationToken ct);
}
