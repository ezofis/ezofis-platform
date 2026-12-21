using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Infrastructure.Options;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Scores yes/no questions about one email. Returns question id → probability of yes.</summary>
public interface ILayaEmailClassifier
{
    Task<IReadOnlyDictionary<string, double>> ScoreAsync(
        string? subject,
        string? body,
        string? sender,
        IReadOnlyList<LayaQuestion> questions,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Asks EZOFIS Decide (Laya typed decisions, reached through the agents service: <c>POST /internal/decide</c>,
/// see <c>contracts/decide/README.md</c>). Subject-only questions are asked about the subject alone, the others about
/// subject, sender and body. At most 20 questions per call, so larger sets are split. Email text is never logged.
/// Throws <see cref="InvalidOperationException"/> when Decide is off, not configured or fails.
/// </summary>
public sealed class LayaEmailClassifier : ILayaEmailClassifier
{
    public const string KeyHeader = "X-Gateway-Key";
    private const int MaxQuestions = 64;
    private const int QuestionsPerCall = 20;
    private const int MaxBodyChars = 3000;
    private const int TimeoutSeconds = 30;

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly AgentRunClientOptions _run;
    private readonly AgentsChatOptions _agents;
    private readonly ILogger<LayaEmailClassifier> _logger;

    public LayaEmailClassifier(
        IHttpClientFactory httpClientFactory,
        IOptions<AgentRunClientOptions> run,
        IOptions<AgentsChatOptions> agents,
        ILogger<LayaEmailClassifier> logger)
    {
        _httpClientFactory = httpClientFactory;
        _run = run.Value;
        _agents = agents.Value;
        _logger = logger;
    }

    public async Task<IReadOnlyDictionary<string, double>> ScoreAsync(
        string? subject,
        string? body,
        string? sender,
        IReadOnlyList<LayaQuestion> questions,
        CancellationToken cancellationToken = default)
    {
        var scores = new Dictionary<string, double>(StringComparer.Ordinal);
        if (questions.Count == 0)
            return scores;
        if (questions.Count > MaxQuestions)
            throw new InvalidOperationException($"Too many email filter questions ({questions.Count}); at most {MaxQuestions}.");

        var baseUrl = !string.IsNullOrWhiteSpace(_run.BaseUrl)
            ? _run.BaseUrl!.Trim().TrimEnd('/')
            : AgentRunClient.BaseUrlFromChatUrl(_agents.ResolveChatUrl());
        if (baseUrl.Length == 0 || string.IsNullOrWhiteSpace(_run.GatewayKey))
            throw new InvalidOperationException("The agents service is not configured (base URL or gateway key missing), so the email categories cannot be checked.");

        var subjectState = new JsonObject { ["subject"] = subject ?? string.Empty };
        var fullState = new JsonObject
        {
            ["subject"] = subject ?? string.Empty,
            ["sender"] = sender ?? string.Empty,
            ["body"] = Trim(body, MaxBodyChars),
        };

        var client = _httpClientFactory.CreateClient(nameof(LayaEmailClassifier));
        client.Timeout = TimeSpan.FromSeconds(TimeoutSeconds);

        var calls = new List<Task<IReadOnlyDictionary<string, double>>>();
        foreach (var (state, group) in new[]
                 {
                     (subjectState, questions.Where(q => q.SubjectOnly).ToList()),
                     (fullState, questions.Where(q => !q.SubjectOnly).ToList()),
                 })
        {
            foreach (var chunk in group.Chunk(QuestionsPerCall))
                calls.Add(AskAsync(client, baseUrl, state, chunk, cancellationToken));
        }

        foreach (var result in await Task.WhenAll(calls))
            foreach (var (id, p) in result)
                scores[id] = p;
        return scores;
    }

    /// <summary>One Decide call. Our ids have ':' (not allowed there), so questions are sent as q0, q1, … and mapped back.</summary>
    private async Task<IReadOnlyDictionary<string, double>> AskAsync(
        HttpClient client, string baseUrl, JsonObject state, LayaQuestion[] questions, CancellationToken cancellationToken)
    {
        var qs = new JsonObject();
        for (var i = 0; i < questions.Length; i++)
            qs[$"q{i}"] = new JsonObject { ["type"] = "noul", ["instructions"] = questions[i].Text };
        var payload = new JsonObject
        {
            ["state"] = state.DeepClone(),
            ["questions"] = qs,
            ["caller"] = "email_filter",
        };

        using var request = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/internal/decide")
        {
            Content = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        request.Headers.Add(KeyHeader, _run.GatewayKey);

        HttpResponseMessage response;
        try
        {
            response = await client.SendAsync(request, cancellationToken);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning("EZOFIS Decide (agents) is not reachable: {Error}", ex.Message);
            throw new InvalidOperationException("The email category check (EZOFIS Decide) is not reachable right now.", ex);
        }

        using (response)
        {
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                var code = TryRead(text)?["error"]?.GetValue<string>();
                _logger.LogWarning("EZOFIS Decide returned {StatusCode} {Error}", (int)response.StatusCode, code);
                throw new InvalidOperationException(
                    $"The email category check (EZOFIS Decide) returned {(int)response.StatusCode}{(code is null ? "" : $" ({code})")}.");
            }

            var answers = TryRead(text)?["answers"]
                ?? throw new InvalidOperationException("The email category check (EZOFIS Decide) returned an unreadable answer.");
            var scores = new Dictionary<string, double>(StringComparer.Ordinal);
            for (var i = 0; i < questions.Length; i++)
            {
                if (answers[$"q{i}"]?["noul"] is JsonValue v && v.TryGetValue<double>(out var p))
                    scores[questions[i].Id] = p;
            }
            return scores;
        }
    }

    private static JsonNode? TryRead(string text)
    {
        try
        {
            return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string Trim(string? text, int max)
    {
        var clean = string.Join('\n', (text ?? string.Empty)
            .Replace("\r\n", "\n")
            .Split('\n')
            .Select(l => l.TrimEnd())
            .Where(l => !l.StartsWith('>')));
        clean = System.Text.RegularExpressions.Regex.Replace(clean, @"\n{3,}", "\n\n").Trim();
        return clean.Length > max ? clean[..max] : clean;
    }
}
