namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// OCR a stored file into the requested fields.
/// The file is either already in the tenant's blob container (<see cref="FilePath"/>) or uploaded
/// with the request, saved there first, and then sent to the agents by path.
/// </summary>
public sealed class StaticMetadataOcrRequest
{
    /// <summary>Set by the API from the access token / X-Tenant-Id, never from the client.</summary>
    public Guid TenantId { get; set; }

    /// <summary>Path inside the tenant container (ezts{tenantId}), e.g. ocr-static/2026/11/13/x.pdf.</summary>
    public string FilePath { get; set; } = string.Empty;

    /// <summary>Requested fields as "Name,TYPE", e.g. "Invoice Number,SHORT_TEXT".</summary>
    public IReadOnlyList<string> Parameters { get; set; } = Array.Empty<string>();

    public IReadOnlyList<string> TableParameters { get; set; } = Array.Empty<string>();

    public string? PageNo { get; set; }
    public string? OcrType { get; set; }
    public string? ValidateType { get; set; }
    public string? EnvType { get; set; }
    public string? WorkflowId { get; set; }
    public string? RepositoryId { get; set; }
}

/// <summary>Result returned to the caller: {"ocrResult":[…]} or {"error":"…"} with its status code.</summary>
/// <param name="Usage">Tokens the OCR agent used (its /chat <c>token_usage</c>), for the credit charge.</param>
public sealed record StaticMetadataOcrProxyResult(int StatusCode, string? ContentType, string Body, AiTokenUsage? Usage = null);

/// <summary>Calls the existing agents OCR (<c>POST /chat</c>, <c>intent=ocr</c>); saves uploaded files to blob first.</summary>
public interface IStaticMetadataOcrClient
{
    /// <summary>Save an uploaded file to the tenant container under ocr-static/ and return its blob path.</summary>
    Task<string> SaveUploadAsync(
        Guid tenantId,
        Stream content,
        string fileName,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The repository's own fields as OCR parameters ("Name, TYPE"), like uploadForOcr; table fields are
    /// left out. Null when the repository does not exist for this tenant.
    /// </summary>
    Task<IReadOnlyList<string>?> GetRepositoryParametersAsync(
        Guid tenantId,
        Guid repositoryId,
        CancellationToken cancellationToken = default);

    Task<StaticMetadataOcrProxyResult> ExtractAsync(
        StaticMetadataOcrRequest request,
        CancellationToken cancellationToken = default);
}
