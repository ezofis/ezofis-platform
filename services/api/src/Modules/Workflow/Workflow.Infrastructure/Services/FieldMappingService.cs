using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Field mapping (source columns ↔ form fields) through the agents service: POST
/// <c>{Agents:ChatUrl}</c> with <c>intent=field_map</c>. The agent pairs same-named fields
/// itself and makes one model call for the rest; the tenant id picks the tenant's model.
/// Returns the agent's <c>field_map_result</c>, which has the shape the screens read:
/// <c>{ headerFields: [{ masterField, excelField, dataType }], lineItemFields: [...] }</c>.
/// </summary>
public sealed class FieldMappingService : IFieldMappingService
{
    public const string Intent = "field_map";

    private static readonly JsonSerializerOptions SerializerOptions = new()
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly AgentsChatOptions _agentsChat;
    private readonly ITenantContext _tenantContext;
    private readonly ILogger<FieldMappingService> _logger;

    public FieldMappingService(
        IHttpClientFactory httpClientFactory,
        IOptions<AgentsChatOptions> agentsChat,
        ITenantContext tenantContext,
        ILogger<FieldMappingService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _agentsChat = agentsChat.Value;
        _tenantContext = tenantContext;
        _logger = logger;
    }

    public async Task<JsonElement> MapFieldsAsync(
        FieldMappingRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (request.ExcelSheets.Count == 0)
            throw new ArgumentException("excelSheets is required.");
        if (request.HeaderFields.Count == 0 && request.LineItemFields.Count == 0)
            throw new ArgumentException("At least one of headerFields or lineItemFields is required.");

        var chatUrl = _agentsChat.ResolveChatUrl();
        if (string.IsNullOrWhiteSpace(chatUrl))
            throw new InvalidOperationException("Agents:ChatUrl is not configured.");

        var tenantId = _tenantContext.TenantId;
        // The request's own [JsonPropertyName]s give excelSheets / headerFields / lineItemFields.
        var body = JsonSerializer.Serialize(new
        {
            session_id = $"field-map-{Guid.NewGuid():N}",
            intent = Intent,
            message = "Map fields",
            payload = new
            {
                tenant_id = tenantId?.ToString("D"),
                form_payload = request
            }
        }, SerializerOptions);

        var client = _httpClientFactory.CreateClient(nameof(FieldMappingService));
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var httpRequest = new HttpRequestMessage(HttpMethod.Post, chatUrl) { Content = content };
        httpRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        var started = System.Diagnostics.Stopwatch.StartNew();
        using var response = await client.SendAsync(httpRequest, cancellationToken);
        var responseText = await response.Content.ReadAsStringAsync(cancellationToken);

        if (response.StatusCode == HttpStatusCode.BadRequest)
            throw new ArgumentException(ReadDetail(responseText) ?? "The field-mapping request was rejected.");

        if (!response.IsSuccessStatusCode)
        {
            _logger.LogWarning(
                "Agents field_map returned {StatusCode} after {ElapsedMs} ms: {Body}",
                (int)response.StatusCode,
                started.ElapsedMilliseconds,
                Truncate(responseText, 2000));
            throw new InvalidOperationException(
                $"Field-mapping agent returned {(int)response.StatusCode}: {ReadDetail(responseText) ?? Truncate(responseText, 500)}");
        }

        JsonElement result;
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(responseText) ? "{}" : responseText);
            if (!doc.RootElement.TryGetProperty("field_map_result", out var found)
                || found.ValueKind != JsonValueKind.Object)
            {
                throw new InvalidOperationException("Field-mapping agent returned no field_map_result.");
            }
            result = found.Clone();
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("Field-mapping agent returned a response that is not JSON.");
        }

        _logger.LogInformation(
            "Agents field_map for tenant {TenantId}: sheets={SheetCount}, headerFields={HeaderCount}, lineItemFields={LineCount}, aiCalled={AiCalled}, {ElapsedMs} ms",
            tenantId,
            request.ExcelSheets.Count,
            request.HeaderFields.Count,
            request.LineItemFields.Count,
            result.TryGetProperty("aiCalled", out var ai) && ai.ValueKind == JsonValueKind.True,
            started.ElapsedMilliseconds);

        return result;
    }

    /// <summary>FastAPI error body <c>{"detail": "..."}</c>, when present.</summary>
    private static string? ReadDetail(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.ValueKind == JsonValueKind.Object
                   && doc.RootElement.TryGetProperty("detail", out var detail)
                   && detail.ValueKind == JsonValueKind.String
                ? detail.GetString()
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string Truncate(string? value, int max)
    {
        if (string.IsNullOrEmpty(value) || value.Length <= max)
            return value ?? string.Empty;
        return value[..max] + "…";
    }
}
