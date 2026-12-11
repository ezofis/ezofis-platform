using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Api.Services;

/// <summary>
/// Designs a data table from a chat message with the agents service (<c>POST {agents}/api/agents/tables/draft</c>).
/// Sends the message, the recent chat and the column names and types, never the table's rows. Saves nothing.
/// </summary>
public interface ITableAiService
{
    /// <exception cref="TableAiUnavailableException">Turned off, not configured, or the agents service cannot answer.</exception>
    Task<TableAiDraftResult> DraftAsync(
        Guid tenantId, Guid? userId, TableAiDraftRequest request, CancellationToken cancellationToken = default);
}

public sealed class TableAiUnavailableException(string message) : Exception(message);

/// <param name="Message">What the person typed.</param>
/// <param name="Columns">The table's columns now; empty for a new table.</param>
/// <param name="History">The chat before this message, oldest first.</param>
public sealed record TableAiDraftRequest(
    string Message,
    string? Name = null,
    string? Description = null,
    IReadOnlyList<TableAiColumn>? Columns = null,
    IReadOnlyList<TableAiChatTurn>? History = null,
    string? Locale = null);

/// <param name="Id">The screen's id of a column the table already has; null for a new one.</param>
/// <param name="Columns">TABLE columns only: the inner columns.</param>
public sealed record TableAiColumn(
    string? Id, string? Label, string? Type, IReadOnlyList<TableAiInnerColumn>? Columns = null);

public sealed record TableAiInnerColumn(string? Label, string? Type);

/// <param name="Role">user or assistant.</param>
public sealed record TableAiChatTurn(string? Role, string? Text);

/// <summary>The whole table as it should be after the message.</summary>
/// <param name="Rows">Sample rows, only when asked for: column label to value.</param>
public sealed record TableAiDraftResult(
    string Reply,
    string Name,
    string Description,
    IReadOnlyList<TableAiColumn> Columns,
    IReadOnlyList<Dictionary<string, string>> Rows,
    bool ClearRows)
{
    /// <summary>How the AI got to the answer, in short steps.</summary>
    public IReadOnlyList<string> Thinking { get; init; } = [];

    [JsonIgnore]
    public AiTokenUsage? Usage { get; init; }
}

public sealed class TableAiService(
    HttpClient http,
    IOptions<AgentsChatOptions> agents,
    IOptions<TableAiOptions> options,
    ILogger<TableAiService> logger) : ITableAiService
{
    private const string AgentPath = "/api/agents/tables/draft";
    private const string Unavailable = "The AI service is not available right now.";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<TableAiDraftResult> DraftAsync(
        Guid tenantId, Guid? userId, TableAiDraftRequest request, CancellationToken cancellationToken = default)
    {
        var message = Trim(request.Message, 4000);
        if (message.Length == 0)
            throw new ArgumentException("Describe the table you need.");
        if (!options.Value.Enabled)
            throw new TableAiUnavailableException("Building tables with AI is turned off.");
        var url = agents.Value.ResolveServiceUrl(AgentPath);
        if (string.IsNullOrWhiteSpace(url))
            throw new TableAiUnavailableException("The AI service is not configured.");

        var payload = new
        {
            tenantId = tenantId.ToString("D"),
            userId = userId?.ToString("D"),
            locale = Trim(request.Locale, 10) is { Length: > 0 } locale ? locale : "en",
            message,
            name = Trim(request.Name, 200),
            description = Trim(request.Description, 1000),
            columns = (request.Columns ?? []).Take(200).Where(c => !string.IsNullOrEmpty(c.Id)).Select(c => new
            {
                id = Trim(c.Id, 40),
                label = Trim(c.Label, 200),
                type = Trim(c.Type, 20),
                columns = (c.Columns ?? []).Take(100).Select(i => new { label = Trim(i.Label, 200), type = Trim(i.Type, 20) }),
            }),
            history = (request.History ?? []).Where(h => h.Role is "user" or "assistant").TakeLast(10)
                .Select(h => new { role = h.Role, text = Trim(h.Text, 2000) }),
        };

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(options.Value.TimeoutSeconds, 5, 180)));
        try
        {
            using var response = await http.PostAsJsonAsync(url, payload, Json, timeout.Token);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Table AI draft failed with HTTP {Status}", (int)response.StatusCode);
                throw new TableAiUnavailableException(Unavailable);
            }

            var body = await response.Content.ReadAsStringAsync(timeout.Token);
            var reply = JsonSerializer.Deserialize<AgentReply>(body, Json) ?? new AgentReply();
            return new TableAiDraftResult(
                reply.Reply ?? "", reply.Name ?? "", reply.Description ?? "", reply.Columns ?? [], reply.Rows ?? [], reply.ClearRows)
            {
                Thinking = reply.Thinking ?? [],
                Usage = AiTokenUsage.FromAgentJson(body),
            };
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested
            && ex is HttpRequestException or OperationCanceledException or JsonException)
        {
            logger.LogWarning("Table AI draft call failed: {Type}", ex.GetType().Name);
            throw new TableAiUnavailableException(Unavailable);
        }
    }

    private static string Trim(string? value, int max)
    {
        var v = value?.Trim() ?? "";
        return v.Length > max ? v[..max] : v;
    }

    private sealed class AgentReply
    {
        public string? Reply { get; set; }
        public string? Name { get; set; }
        public string? Description { get; set; }
        public List<TableAiColumn>? Columns { get; set; }
        public List<Dictionary<string, string>>? Rows { get; set; }
        public bool ClearRows { get; set; }
        public List<string>? Thinking { get; set; }
    }
}
