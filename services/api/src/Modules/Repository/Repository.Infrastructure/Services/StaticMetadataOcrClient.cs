using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.BlobStorage;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Static-metadata OCR: uploaded files are saved to the tenant blob container
/// (ezts{tenantId}/ocr-static/yyyy/MM/dd/{guid}_{name}), then the blob path is sent to the existing
/// agents OCR (<c>POST /chat</c>, <c>intent=ocr</c>), which downloads and reads it. The agents'
/// <c>ocr_result.ocrResult</c> is returned as <c>{"ocrResult":[{name,value,type}]}</c>.
/// </summary>
public sealed class StaticMetadataOcrClient : IStaticMetadataOcrClient
{
    public const string UploadFolder = "ocr-static";

    private static readonly Regex UnsafeFileNameChars = new(@"[^A-Za-z0-9._\- ]", RegexOptions.Compiled);

    private readonly HttpClient _httpClient;
    private readonly AgentsChatOptions _agents;
    private readonly IEzofisBlobStorageService _blobStorage;
    private readonly IStaticRepositoryProvisioner _repositories;
    private readonly ILogger<StaticMetadataOcrClient> _logger;

    public StaticMetadataOcrClient(
        HttpClient httpClient,
        IOptions<AgentsChatOptions> agents,
        IEzofisBlobStorageService blobStorage,
        IStaticRepositoryProvisioner repositories,
        ILogger<StaticMetadataOcrClient> logger)
    {
        _httpClient = httpClient;
        _agents = agents.Value;
        _blobStorage = blobStorage;
        _repositories = repositories;
        _logger = logger;
    }

    public async Task<IReadOnlyList<string>?> GetRepositoryParametersAsync(
        Guid tenantId,
        Guid repositoryId,
        CancellationToken cancellationToken = default)
    {
        var repo = await _repositories.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo is null)
            return null;
        // Same field list uploadForOcr builds from the repository (table fields excluded).
        return OcrFieldParameterBuilder.BuildParameters(null, repo);
    }

    public async Task<string> SaveUploadAsync(
        Guid tenantId,
        Stream content,
        string fileName,
        CancellationToken cancellationToken = default)
    {
        if (!_blobStorage.IsConfigured)
            throw new InvalidOperationException("File storage is not configured (EzofisBlobStorage:ConnectionString).");

        var blobPath = BuildUploadPath(fileName, DateTime.UtcNow);
        // Default createContainerIfNotExists: the tenant container is made on its first write.
        var client = _blobStorage.GetBlobClient(tenantId, blobPath);
        await client.UploadAsync(content, overwrite: true, cancellationToken);
        _logger.LogInformation("Static metadata OCR file saved tenant={TenantId} path={Path}", tenantId, blobPath);
        return blobPath;
    }

    public async Task<StaticMetadataOcrProxyResult> ExtractAsync(
        StaticMetadataOcrRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (request.TenantId == Guid.Empty)
            throw new ArgumentException("Tenant context is required.");
        if (string.IsNullOrWhiteSpace(request.FilePath))
            throw new ArgumentException("filepath or file is required.");
        if (request.Parameters.Count == 0)
            throw new ArgumentException("parameters is required, for example [\"Invoice Number,SHORT_TEXT\"].");

        var url = _agents.ResolveChatUrl();
        if (string.IsNullOrWhiteSpace(url))
            throw new InvalidOperationException("Agents:ChatUrl is not configured.");

        // Existing agents OCR: same /chat call the other features use, intent=ocr with a blob filepath.
        var body = new Dictionary<string, object?>
        {
            ["session_id"] = $"ocr-static-{Guid.NewGuid():N}",
            ["intent"] = "ocr",
            ["payload"] = new Dictionary<string, object?>
            {
                ["tenant_id"] = request.TenantId.ToString("D"),
                ["filepath"] = request.FilePath.Trim(),
                ["pageno"] = string.IsNullOrWhiteSpace(request.PageNo) ? "1" : request.PageNo.Trim(),
                ["parameters"] = request.Parameters,
                ["tableparameters"] = request.TableParameters
            }
        };

        _logger.LogInformation(
            "Static metadata OCR {Url} tenant={TenantId} path={Path} fields={FieldCount}",
            url, request.TenantId, request.FilePath, request.Parameters.Count);

        using var response = await _httpClient.PostAsync(
            url,
            new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"),
            cancellationToken);
        var content = await response.Content.ReadAsStringAsync(cancellationToken);

        if (!response.IsSuccessStatusCode)
        {
            _logger.LogWarning("Static metadata OCR /chat returned {StatusCode}: {Body}",
                (int)response.StatusCode, content.Length > 500 ? content[..500] : content);
            var status = (int)response.StatusCode;
            var error = status is >= 400 and < 500
                ? ReadAgentError(content) ?? "The file could not be read. Check filepath and pageno."
                : "The fields could not be read from this file.";
            return Json(status is >= 400 and < 500 ? status : 502, new JsonObject { ["error"] = error });
        }

        return Reshape(content, request.TableParameters.Count > 0);
    }

    /// <summary>
    /// /chat response -> {"ocrResult":[{name,value,type}]} (+ tableResult when tables were asked for).
    /// No text read from the file -> 422.
    /// </summary>
    private static StaticMetadataOcrProxyResult Reshape(string chatJson, bool includeTables)
    {
        JsonNode? root;
        try
        {
            root = JsonNode.Parse(chatJson);
        }
        catch (JsonException)
        {
            return Json(502, new JsonObject { ["error"] = "The OCR service returned an unexpected response." });
        }

        var ocr = root?["ocr_result"] as JsonObject;
        if (ocr is null)
            return Json(502, new JsonObject { ["error"] = "The OCR service returned an unexpected response." });

        var ocrText = ocr["ocr_text"]?.GetValueKind() == JsonValueKind.String ? ocr["ocr_text"]!.GetValue<string>() : null;
        if (string.IsNullOrWhiteSpace(ocrText))
            return Json(422, new JsonObject { ["error"] = "No text could be read from the file. Check the file and pageno." });

        var fields = new JsonArray();
        if (ocr["ocrResult"] is JsonArray items)
        {
            foreach (var item in items.OfType<JsonObject>())
            {
                var value = item["value"];
                fields.Add(new JsonObject
                {
                    ["name"] = item["name"]?.DeepClone(),
                    ["value"] = value is null ? JsonValue.Create(string.Empty) : value.DeepClone(),
                    ["type"] = item["type"]?.DeepClone()
                });
            }
        }

        var output = new JsonObject { ["ocrResult"] = fields };
        if (includeTables && ocr["tableResult"] is JsonArray { Count: > 0 } tables)
            output["tableResult"] = tables.DeepClone();
        return Json(200, output) with { Usage = AiTokenUsage.FromAgentJson(chatJson) };
    }

    private static string? ReadAgentError(string body)
    {
        try
        {
            var node = JsonNode.Parse(body);
            var detail = node?["detail"] ?? node?["error"];
            return detail?.GetValueKind() == JsonValueKind.String ? detail.GetValue<string>() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static StaticMetadataOcrProxyResult Json(int status, JsonNode body) =>
        new(status, "application/json", body.ToJsonString());

    /// <summary>ocr-static/yyyy/MM/dd/{guid}_{safe name}; never uses client folders, so no path tricks.</summary>
    public static string BuildUploadPath(string? fileName, DateTime utcNow)
    {
        var name = Path.GetFileName((fileName ?? string.Empty).Replace('\\', '/').Split('/').Last());
        name = UnsafeFileNameChars.Replace(name, "_").Trim(' ', '.');
        if (string.IsNullOrWhiteSpace(name))
            name = "document.pdf";
        if (name.Length > 120)
        {
            var ext = Path.GetExtension(name);
            name = name[..(120 - ext.Length)] + ext;
        }

        return $"{UploadFolder}/{utcNow:yyyy}/{utcNow:MM}/{utcNow:dd}/{Guid.NewGuid():N}_{name}";
    }
}
