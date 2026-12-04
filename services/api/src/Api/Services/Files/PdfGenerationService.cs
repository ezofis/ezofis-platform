using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services.Files;

/// <summary>Values for the template's fields (<c>{fieldName: value}</c>) and the name to save the file as.</summary>
public sealed record GeneratePdfRequest(JsonElement? Data, string? FileName);

/// <summary>
/// PDF generation for callers of the API (MCP design N-17): sends the template and the values to the agents service's
/// <c>POST /api/pdf/generate</c>, keeps the bytes in the organization's upload staging area and answers a signed download
/// link, so the file never passes through a model.
/// </summary>
public sealed class PdfGenerationService
{
    public const string LinkKind = "generated_pdf";
    private const int MaxDataChars = 2_000_000;

    private readonly HttpClient _http;
    private readonly IOptions<AgentsChatOptions> _agents;
    private readonly IOptionsMonitor<FilesOptions> _options;
    private readonly IConfiguration _configuration;
    private readonly IUploadStagingStorage _storage;
    private readonly FileLinkTokens _tokens;
    private readonly ILogger<PdfGenerationService> _logger;
    private readonly TimeProvider _clock;

    public PdfGenerationService(
        HttpClient http,
        IOptions<AgentsChatOptions> agents,
        IOptionsMonitor<FilesOptions> options,
        IConfiguration configuration,
        IUploadStagingStorage storage,
        FileLinkTokens tokens,
        ILogger<PdfGenerationService> logger,
        TimeProvider? clock = null)
    {
        _http = http;
        _agents = agents;
        _options = options;
        _configuration = configuration;
        _storage = storage;
        _tokens = tokens;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    public static string PathOf(Guid fileId) => $"mcp-generated/{fileId:N}.pdf";

    public async Task<FilesOutcome> GenerateAsync(
        Guid tenantId, Guid userId, bool viaMcp, PdfTemplateDto template, GeneratePdfRequest request, string requestBase, CancellationToken ct)
    {
        if (request.Data is { ValueKind: not (JsonValueKind.Object or JsonValueKind.Null or JsonValueKind.Undefined) })
            return FilesOutcome.Invalid("data must be an object of field names and values.");
        if (request.Data is { ValueKind: JsonValueKind.Object } d && d.GetRawText().Length > MaxDataChars)
            return FilesOutcome.Invalid("data is too large.");

        JsonNode? templateJson;
        try
        {
            templateJson = JsonNode.Parse(template.TemplateJson);
        }
        catch (JsonException)
        {
            templateJson = null;
        }

        if (templateJson is not JsonObject)
            return FilesOutcome.Invalid("This template has no usable design. Open it in the app and save it again.");

        var baseUrl = AiGatewayAdminClient.BaseUrl(_agents.Value.ResolveChatUrl());
        if (baseUrl.Length == 0)
            return Unavailable();

        var fileId = Guid.NewGuid();
        var body = new JsonObject
        {
            ["templateJson"] = templateJson,
            ["formData"] = request.Data is { ValueKind: JsonValueKind.Object } data ? JsonNode.Parse(data.GetRawText()) : new JsonObject(),
            // A random name: the agents service keeps its own copy under this name, so it must not be guessable.
            ["fileName"] = $"{Guid.NewGuid():N}.pdf",
        };

        byte[] pdf;
        int? pages;
        try
        {
            using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
            using var response = await _http.PostAsync($"{baseUrl}/api/pdf/generate", content, ct);
            if (response.StatusCode == System.Net.HttpStatusCode.BadRequest)
                return FilesOutcome.Invalid("The PDF could not be made from this template and these values.");
            if (!response.IsSuccessStatusCode)
                return Unavailable();
            using var answer = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            pdf = Convert.FromBase64String(answer.RootElement.GetProperty("pdf_base64").GetString() ?? "");
            pages = answer.RootElement.TryGetProperty("page_count", out var p) && p.TryGetInt32(out var n) ? n : null;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or FormatException or KeyNotFoundException or InvalidOperationException
                                       || (ex is TaskCanceledException && !ct.IsCancellationRequested))
        {
            _logger.LogWarning(ex, "PDF generation failed for template {TemplateId}.", template.Id);
            return Unavailable();
        }

        if (pdf.Length == 0)
            return Unavailable();

        using (var stream = new MemoryStream(pdf, writable: false))
            await _storage.WriteAsync(tenantId, PathOf(fileId), stream, "application/pdf", ct);

        var expires = _clock.GetUtcNow().AddMinutes(Math.Clamp(_options.CurrentValue.DownloadMinutes, 1, 60));
        var token = _tokens.CreateDownload(new DownloadToken(
            tenantId, Guid.NewGuid(), userId, LinkKind, Guid.Empty, fileId, null, null, null, null, expires, viaMcp));

        var configured = _options.CurrentValue.PublicBaseUrl;
        if (string.IsNullOrWhiteSpace(configured))
            configured = _configuration["RepositoryShare:FrontendBaseUrl"];
        var publicBase = string.IsNullOrWhiteSpace(configured) ? requestBase : configured.Trim();

        return FilesOutcome.Ok(new Dictionary<string, object?>
        {
            ["download_link"] = $"{publicBase.TrimEnd('/')}/api/files/d/{token}",
            ["expires_at"] = expires.UtcDateTime,
            ["file_name"] = FileNameOf(request.FileName, template.Name),
            ["size"] = pdf.Length,
            ["page_count"] = pages,
        });
    }

    private static string FileNameOf(string? asked, string templateName)
    {
        var name = string.IsNullOrWhiteSpace(asked) ? templateName : asked.Trim();
        var safe = new string(name.Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' or '_' or ' ' ? c : '_').ToArray()).Trim(' ', '.');
        if (safe.Length == 0)
            safe = "document";
        return safe.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) ? safe : $"{safe}.pdf";
    }

    private static FilesOutcome Unavailable() =>
        FilesOutcome.Error(StatusCodes.Status503ServiceUnavailable, "unavailable", "The PDF service is not available. Try again later.");
}
