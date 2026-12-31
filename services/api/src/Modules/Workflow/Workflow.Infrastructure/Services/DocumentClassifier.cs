using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <param name="Outcome"><c>matched</c>, <c>other</c> or <c>unsure</c>.</param>
/// <param name="Reason">Why, as a code: matched, no_match, no_text, near_miss, tie, no_score.</param>
public sealed record DocumentClassification(string Outcome, string? CategoryId, string? CategoryLabel, string Reason, JsonObject? Scores);

/// <summary>EZOFIS Decide, or the file's OCR, cannot answer right now. <see cref="CanRetry"/> is false when Decide is switched off.</summary>
public sealed class DocumentClassifierUnavailableException(string message, bool canRetry) : Exception(message)
{
    public bool CanRetry { get; } = canRetry;
}

/// <summary>Document classification by EZOFIS Decide through the agents service (<c>contracts/decide/README.md</c>).</summary>
public interface IDocumentClassifier
{
    Task<DocumentClassification> ClassifyAsync(
        Guid tenantId,
        IReadOnlyList<WorkflowClassificationJson.Category> categories,
        string? filePath,
        IReadOnlyList<KeyValuePair<string, string>> formFields,
        CancellationToken cancellationToken = default);

    /// <summary>Finds the best question and threshold for a category from its name and description (about half a minute).</summary>
    /// <exception cref="InvalidOperationException">It could not be prepared; the message can be shown.</exception>
    Task<JsonObject> TuneAsync(Guid tenantId, string label, string description, CancellationToken cancellationToken = default);
}

public sealed class DocumentClassifier : IDocumentClassifier
{
    private const string KeyHeader = "X-Gateway-Key";

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly AgentRunClientOptions _run;
    private readonly AgentsChatOptions _agents;
    private readonly ILogger<DocumentClassifier> _logger;

    public DocumentClassifier(
        IHttpClientFactory httpClientFactory,
        IOptions<AgentRunClientOptions> run,
        IOptions<AgentsChatOptions> agents,
        ILogger<DocumentClassifier> logger)
    {
        _httpClientFactory = httpClientFactory;
        _run = run.Value;
        _agents = agents.Value;
        _logger = logger;
    }

    public async Task<DocumentClassification> ClassifyAsync(
        Guid tenantId,
        IReadOnlyList<WorkflowClassificationJson.Category> categories,
        string? filePath,
        IReadOnlyList<KeyValuePair<string, string>> formFields,
        CancellationToken cancellationToken = default)
    {
        var (status, body) = await PostAsync("/internal/decide/classify", tenantId, BuildBody(categories, filePath, formFields), cancellationToken);
        if (status is >= 200 and < 300 && Text(body, "outcome") is { Length: > 0 } outcome)
        {
            var category = body!["category"] as JsonObject;
            return new DocumentClassification(
                outcome, Text(category, "id"), Text(category, "label"), Text(body, "reason") ?? string.Empty, body["scores"]?.DeepClone() as JsonObject);
        }

        if (status is 400 or 422)
            throw new InvalidOperationException($"The step's categories are not valid: {Text(body, "message") ?? "check the step"}");
        throw new DocumentClassifierUnavailableException(
            Text(body, "error") == "ocr_failed" ? "the file could not be read" : "EZOFIS Decide is not available",
            canRetry: status is 0 or >= 500 and not 503);
    }

    public async Task<JsonObject> TuneAsync(Guid tenantId, string label, string description, CancellationToken cancellationToken = default)
    {
        var (status, body) = await PostAsync(
            "/internal/decide/tune", tenantId,
            new JsonObject { ["label"] = label, ["description"] = description, ["kind"] = "document" }, cancellationToken);
        if (status is >= 200 and < 300 && body != null)
            return body;
        throw new InvalidOperationException(
            status == 400 && Text(body, "message") is { Length: > 0 } message
                ? message
                : "The category could not be prepared right now. It will use its description until it is prepared.");
    }

    internal static JsonObject BuildBody(
        IReadOnlyList<WorkflowClassificationJson.Category> categories, string? filePath, IReadOnlyList<KeyValuePair<string, string>> formFields)
    {
        var body = new JsonObject
        {
            ["categories"] = new JsonArray([.. categories.Select(c => (JsonNode)new JsonObject
            {
                ["id"] = c.Id,
                ["label"] = c.Label,
                ["description"] = c.Description,
                ["question"] = c.Question,
                ["threshold"] = c.Threshold,
                ["excludes"] = new JsonArray([.. (c.Excludes ?? []).Where(x => !string.IsNullOrWhiteSpace(x.Question)).Take(3)
                    .Select(x => (JsonNode)new JsonObject { ["question"] = x.Question, ["threshold"] = x.Threshold })]),
            })]),
            ["form_fields"] = new JsonArray([.. formFields.Take(300)
                .Select(f => (JsonNode)new JsonObject { ["label"] = f.Key.Length > 300 ? f.Key[..300] : f.Key, ["value"] = f.Value })]),
        };
        if (!string.IsNullOrWhiteSpace(filePath))
            body["file_path"] = filePath;
        return body;
    }

    /// <summary>The status and JSON body; status 0 when the agents service did not answer.</summary>
    private async Task<(int Status, JsonObject? Body)> PostAsync(string path, Guid tenantId, JsonObject payload, CancellationToken cancellationToken)
    {
        var baseUrl = !string.IsNullOrWhiteSpace(_run.BaseUrl)
            ? _run.BaseUrl!.Trim().TrimEnd('/')
            : AgentRunClient.BaseUrlFromChatUrl(_agents.ResolveChatUrl());
        if (baseUrl.Length == 0 || string.IsNullOrWhiteSpace(_run.GatewayKey))
            throw new DocumentClassifierUnavailableException("the agents service is not configured", canRetry: false);

        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + path)
        {
            Content = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        request.Headers.Add(KeyHeader, _run.GatewayKey);
        request.Headers.Add("X-Tenant-Id", tenantId.ToString("D"));
        try
        {
            using var response = await _httpClientFactory.CreateClient(nameof(DocumentClassifier)).SendAsync(request, cancellationToken);
            var body = TryParse(await response.Content.ReadAsStringAsync(cancellationToken));
            if (!response.IsSuccessStatusCode)
                _logger.LogWarning("{Path} returned {StatusCode} ({Error}).", path, (int)response.StatusCode, Text(body, "error"));
            return ((int)response.StatusCode, body);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning("{Path} is not reachable: {Error}", path, ex.Message);
            return (0, null);
        }
    }

    private static JsonObject? TryParse(string text)
    {
        try
        {
            return JsonNode.Parse(text) as JsonObject;
        }
        catch (JsonException)
        {
            return null; // a gateway error page: the status code says enough
        }
    }

    private static string? Text(JsonObject? obj, string name) =>
        obj?[name] is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;
}
