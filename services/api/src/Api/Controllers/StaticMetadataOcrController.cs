using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using SaaSApp.Api.Services.Files;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Security;

namespace SaaSApp.Api.Controllers;

/// <summary>
/// Static-metadata OCR: read the requested fields from a file. The file is read from the tenant's
/// blob container by the existing agents OCR (<c>POST /chat</c>, <c>intent=ocr</c>), and the result
/// comes back as <c>{"ocrResult":[{name,value,type}]}</c>. An uploaded file is saved to the container first
/// (<c>ocr-static/yyyy/MM/dd/…</c>) and then sent by path. Tenant comes from the access token /
/// <c>X-Tenant-Id</c>; a tenantId in the body is ignored. Optional repositoryId (GUID): when no
/// parameters are sent, that repository's fields are read (like uploadForOcr), and the credit is
/// tagged with the repository.
/// </summary>
[ApiController]
[Route("api/ocr/static-metadata")]
[Authorize(Policy = AuthorizationPolicies.TenantUser)]
[SaaSApp.Api.Filters.RequiresCredits]
public sealed class StaticMetadataOcrController : ControllerBase
{
    private readonly IStaticMetadataOcrClient _client;
    private readonly ITenantProvider _tenantProvider;
    private readonly IActivityCreditCharger _credits;
    private readonly ILogger<StaticMetadataOcrController> _logger;
    private readonly IStagedUploads? _staged;
    private readonly ITenantConnectionProvider? _connection;

    public StaticMetadataOcrController(
        IStaticMetadataOcrClient client,
        ITenantProvider tenantProvider,
        IActivityCreditCharger credits,
        ILogger<StaticMetadataOcrController> logger,
        IStagedUploads? staged = null,
        ITenantConnectionProvider? connection = null)
    {
        _client = client;
        _tenantProvider = tenantProvider;
        _credits = credits;
        _logger = logger;
        _staged = staged;
        _connection = connection;
    }

    /// <summary>
    /// JSON: the file is already in the tenant blob container (filepath), or is one finished staged upload
    /// (<c>upload_ids</c>, design N-05; saved to the container like the multipart route). Body: filepath, parameters
    /// (["Invoice Number,SHORT_TEXT", …]), optional tableparameters, pageno, ocrtype, validatetype,
    /// envType, workflowId, repositoryId.
    /// </summary>
    [HttpPost]
    [Consumes("application/json")]
    [Produces("application/json")]
    public async Task<IActionResult> ExtractJson(
        [FromBody] StaticMetadataOcrJsonRequest? body,
        CancellationToken cancellationToken = default)
    {
        body ??= new StaticMetadataOcrJsonRequest();
        if (body.UploadIds is { Count: > 0 })
            return await ExtractStagedAsync(body, cancellationToken);
        var filePath = Clean(Text(body.FilePath) ?? Text(body.Filepath));
        if (filePath is null)
            return BadRequest(new { error = "filepath is required." });
        if (filePath.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || filePath.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { error = "filepath must be a path inside your tenant storage, not a URL." });

        var request = BuildRequest(
            filePath,
            body.Parameters,
            body.TableParameters,
            Text(body.PageNo),
            Text(body.OcrType),
            Text(body.ValidateType),
            Text(body.EnvType),
            Text(body.WorkflowId),
            Text(body.RepositoryId));
        return await ExtractCoreAsync(request, filePath, cancellationToken);
    }

    /// <summary>
    /// Multipart: <c>file</c> is saved to the tenant blob container, then read. Form fields:
    /// parameters (repeat the field, or one JSON array), optional tableparameters, pageno, ocrtype,
    /// validatetype, envType, workflowId, repositoryId.
    /// </summary>
    [HttpPost("upload")]
    [Consumes("multipart/form-data")]
    [Produces("application/json")]
    [RequestSizeLimit(104_857_600)]
    [RequestFormLimits(MultipartBodyLengthLimit = 104_857_600)]
    public async Task<IActionResult> ExtractUpload(
        IFormFile? file,
        [FromForm] List<string>? parameters,
        [FromForm] List<string>? tableparameters,
        [FromForm] string? pageno,
        [FromForm] string? ocrtype,
        [FromForm] string? validatetype,
        [FromForm] string? envType,
        [FromForm] string? workflowId,
        [FromForm] string? repositoryId,
        CancellationToken cancellationToken = default)
    {
        if (file is not { Length: > 0 })
            return BadRequest(new { error = "No file received." });

        string blobPath;
        try
        {
            await using var stream = file.OpenReadStream();
            blobPath = await _client.SaveUploadAsync(RequireTenantId(), stream, file.FileName, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Static metadata OCR upload to blob failed.");
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The file could not be saved to storage." });
        }

        var request = BuildRequest(
            blobPath,
            parameters,
            tableparameters,
            pageno,
            ocrtype,
            validatetype,
            envType,
            workflowId,
            repositoryId);
        return await ExtractCoreAsync(request, file.FileName, cancellationToken);
    }

    /// <summary>N-05: read a staged upload; it is used up only when the reading succeeded.</summary>
    private async Task<IActionResult> ExtractStagedAsync(StaticMetadataOcrJsonRequest body, CancellationToken cancellationToken)
    {
        var tenantId = RequireTenantId();
        var connection = _connection?.ConnectionString;
        var (upload, error) = await StagedUploadInput.ResolveAsync(_staged, body.UploadIds, tenantId, connection, GetUserId(), cancellationToken);
        if (error is not null)
            return error;

        string blobPath;
        try
        {
            await using var stream = await upload!.OpenAsync(cancellationToken);
            blobPath = await _client.SaveUploadAsync(tenantId, stream, upload.FileName, cancellationToken);
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Static metadata OCR: staged upload could not be saved to storage.");
            return StatusCode(StatusCodes.Status502BadGateway, new { error = "The file could not be saved to storage." });
        }

        var request = BuildRequest(
            blobPath,
            body.Parameters,
            body.TableParameters,
            Text(body.PageNo),
            Text(body.OcrType),
            Text(body.ValidateType),
            Text(body.EnvType),
            Text(body.WorkflowId),
            Text(body.RepositoryId));
        var result = await ExtractCoreAsync(request, upload.FileName, cancellationToken);
        if (result is IStatusCodeActionResult { StatusCode: >= 200 and < 300 })
            await StagedUploadInput.MarkUsedAsync(_staged!, tenantId, connection!, upload, "doc_ocr_extract", cancellationToken);
        return result;
    }

    private StaticMetadataOcrRequest BuildRequest(
        string filePath,
        IEnumerable<string>? parameters,
        IEnumerable<string>? tableParameters,
        string? pageNo,
        string? ocrType,
        string? validateType,
        string? envType,
        string? workflowId,
        string? repositoryId) => new()
    {
        TenantId = RequireTenantId(),
        FilePath = filePath,
        Parameters = CleanList(parameters),
        TableParameters = CleanList(tableParameters),
        PageNo = Clean(pageNo),
        OcrType = Clean(ocrType),
        ValidateType = Clean(validateType),
        EnvType = Clean(envType),
        WorkflowId = Clean(workflowId),
        RepositoryId = Clean(repositoryId)
    };

    private async Task<IActionResult> ExtractCoreAsync(
        StaticMetadataOcrRequest request,
        string sourceName,
        CancellationToken cancellationToken)
    {
        // Optional repositoryId (GUID): with no parameters, read that repository's own fields (like uploadForOcr).
        Guid? repositoryId = Guid.TryParse(request.RepositoryId, out var repoGuid) ? repoGuid : null;
        if (request.Parameters.Count == 0)
        {
            if (repositoryId is null)
                return BadRequest(new
                {
                    error = "parameters is required, for example [\"Invoice Number,SHORT_TEXT\"], or send a repositoryId to use that repository's fields."
                });

            var repoParameters = await _client.GetRepositoryParametersAsync(request.TenantId, repositoryId.Value, cancellationToken);
            if (repoParameters is null)
                return BadRequest(new { error = "Repository not found." });
            if (repoParameters.Count == 0)
                return BadRequest(new { error = "This repository has no fields to read. Send parameters instead." });
            request.Parameters = repoParameters;
        }

        try
        {
            var result = await _client.ExtractAsync(request, cancellationToken);
            if (result.StatusCode is >= 200 and < 300)
            {
                await _credits.TryConsumeAsync(
                    request.TenantId,
                    GetUserId(),
                    ActivityCreditTypes.OcrActivity,
                    ActivityCreditTypes.OcrSubActivity,
                    $"Static metadata OCR {Path.GetFileName(sourceName)}",
                    ActivityCreditTypes.OcrCredit,
                    repositoryId is null ? null : ActivityCreditTypes.RepositoryItem(repositoryId),
                    cancellationToken);
            }

            return new ContentResult
            {
                StatusCode = result.StatusCode,
                Content = result.Body,
                ContentType = IsLikelyJson(result.Body) ? "application/json" : result.ContentType ?? "text/plain"
            };
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return StatusCode(StatusCodes.Status504GatewayTimeout,
                new { error = "Reading the file took too long. Try again, or send fewer pages." });
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Static metadata OCR: agents unreachable.");
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                new { error = "The OCR service is not available right now. Try again later." });
        }
        catch (InvalidOperationException ex)
        {
            return StatusCode(StatusCodes.Status502BadGateway, new { error = ex.Message });
        }
    }

    /// <summary>Repeated form fields, or one JSON array string; Swagger placeholders dropped.</summary>
    private static IReadOnlyList<string> CleanList(IEnumerable<string>? values)
    {
        var output = new List<string>();
        foreach (var raw in values ?? Enumerable.Empty<string>())
        {
            var value = Clean(raw);
            if (value is null)
                continue;
            if (value.StartsWith('['))
            {
                try
                {
                    var items = JsonSerializer.Deserialize<List<string>>(value) ?? new List<string>();
                    output.AddRange(items.Select(Clean).OfType<string>());
                    continue;
                }
                catch (JsonException)
                {
                    // Not a JSON array: keep it as one entry.
                }
            }
            output.Add(value);
        }
        return output;
    }

    /// <summary>JSON values sent as text or numbers ("repositoryId": 3) both become text.</summary>
    private static string? Text(JsonElement? value) => value?.ValueKind switch
    {
        JsonValueKind.String => value.Value.GetString(),
        JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False => value.Value.GetRawText(),
        _ => null
    };

    private static string? Clean(string? value)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrWhiteSpace(trimmed))
            return null;
        // Swagger "Try it out" fills optional strings with the literal "string".
        if (string.Equals(trimmed, "string", StringComparison.OrdinalIgnoreCase)
            || string.Equals(trimmed, "null", StringComparison.OrdinalIgnoreCase))
            return null;
        return trimmed;
    }

    private static bool IsLikelyJson(string body)
    {
        var trimmed = body.TrimStart();
        return trimmed.StartsWith('{') || trimmed.StartsWith('[');
    }

    private Guid? GetUserId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub") ?? User.FindFirstValue("oid");
        return Guid.TryParse(raw, out var id) ? id : null;
    }

    private Guid RequireTenantId() =>
        _tenantProvider.GetTenantId()
        ?? throw new InvalidOperationException("Tenant context is required (access token / X-Tenant-Id).");
}

/// <summary>JSON body for static-metadata OCR. Ids may be text or numbers. Tenant is not taken from the body.</summary>
public sealed class StaticMetadataOcrJsonRequest
{
    public JsonElement? FilePath { get; set; }
    public JsonElement? Filepath { get; set; }
    public List<string>? Parameters { get; set; }
    public List<string>? TableParameters { get; set; }
    public JsonElement? PageNo { get; set; }
    public JsonElement? OcrType { get; set; }
    public JsonElement? ValidateType { get; set; }
    public JsonElement? EnvType { get; set; }
    public JsonElement? WorkflowId { get; set; }
    public JsonElement? RepositoryId { get; set; }

    /// <summary>One finished staged upload (<c>file_upload_finish {target: {kind: "staged"}}</c>) to read instead of filepath (N-05).</summary>
    [JsonPropertyName("upload_ids")]
    public List<Guid>? UploadIds { get; set; }

    /// <summary>Accepted for V5 compatibility and ignored: the tenant comes from the token.</summary>
    public JsonElement? TenantId { get; set; }
}
