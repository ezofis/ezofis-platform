using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Api.Services;

/// <summary>
/// Drafts retention policies with the agents service (<c>POST {agents}/api/agents/retention/draft</c>).
/// Sends only the folder's date and field list (keys, labels, types, options, a few sample values), never document
/// content. Each draft is then checked here with the same rules as a saved policy (via the preview) and counted
/// against the folder. Drafts arrive turned off and marked AI-made; the admin reviews and saves them.
/// </summary>
public sealed class RetentionAiService : IRetentionAiService
{
    private const string AgentPath = "/api/agents/retention/draft";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly HttpClient _http;
    private readonly IRetentionPolicyService _policies;
    private readonly IRetentionPreviewService _preview;
    private readonly AgentsChatOptions _agents;
    private readonly RetentionAiOptions _options;
    private readonly ILogger<RetentionAiService> _logger;

    public RetentionAiService(
        HttpClient http,
        IRetentionPolicyService policies,
        IRetentionPreviewService preview,
        IOptions<AgentsChatOptions> agents,
        IOptions<RetentionAiOptions> options,
        ILogger<RetentionAiService> logger)
    {
        _http = http;
        _policies = policies;
        _preview = preview;
        _agents = agents.Value;
        _options = options.Value;
        _logger = logger;
    }

    public async Task<RetentionAiDraftResult> DraftAsync(
        Guid repositoryId, Guid tenantId, Guid? userId, RetentionAiDraftRequest request, CancellationToken cancellationToken = default)
    {
        if (!_options.Enabled)
            throw new RetentionAiUnavailableException("AI suggestions are turned off.");
        var url = _agents.ResolveServiceUrl(AgentPath);
        if (string.IsNullOrWhiteSpace(url))
            throw new RetentionAiUnavailableException("The AI service is not configured.");

        var mode = string.Equals(request.Mode, "prompt", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(request.Prompt)
            ? "prompt"
            : "suggest";
        var action = RetentionActions.All.Contains(request.Action ?? string.Empty) ? request.Action : null;

        var sources = await _policies.GetSourcesAsync(repositoryId, tenantId, cancellationToken);
        var existing = await _policies.ListAsync(repositoryId, tenantId, cancellationToken);
        var fields = new List<object>();
        foreach (var f in sources.ConditionFields.Take(100))
        {
            IReadOnlyList<string> options = f.Options;
            if (options.Count == 0 && f.DataType == "text" && _options.SendValueSamples && fields.Count < 30)
                options = await _policies.GetValuesAsync(repositoryId, tenantId, f.Key, null, Math.Clamp(_options.MaxValuesPerField, 1, 50), cancellationToken);
            fields.Add(new { key = f.Key, label = f.Label, dataType = f.DataType, operators = f.Operators, options = options.Take(50) });
        }

        var payload = new
        {
            mode,
            tenantId = tenantId.ToString("D"),
            userId = userId?.ToString("D"),
            folderName = Trim(request.FolderName, 200),
            action,
            prompt = mode == "prompt" ? Trim(request.Prompt, 1000) : null,
            locale = Trim(request.Locale, 10) ?? "en",
            maxDrafts = Math.Clamp(request.MaxDrafts, 1, 5),
            triggerSources = sources.TriggerSources.Select(s => new { key = s.Key, label = s.Label, kind = s.Kind, role = s.SuggestedRole }),
            conditionFields = fields,
            existingPolicies = existing.Take(50).Select(p => new { name = p.Name, action = p.Action, triggerSource = p.TriggerSource }),
        };

        AgentReply reply;
        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
        {
            timeout.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(_options.TimeoutSeconds, 5, 180)));
            try
            {
                using var response = await _http.PostAsJsonAsync(url, payload, Json, timeout.Token);
                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("Retention AI draft failed with HTTP {Status}", (int)response.StatusCode);
                    throw new RetentionAiUnavailableException("The AI service is not available right now.");
                }
                reply = await response.Content.ReadFromJsonAsync<AgentReply>(Json, timeout.Token) ?? new AgentReply();
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException && !cancellationToken.IsCancellationRequested)
            {
                _logger.LogWarning("Retention AI draft call failed: {Type}", ex.GetType().Name);
                throw new RetentionAiUnavailableException("The AI service is not available right now.");
            }
        }

        var warnings = new List<string>(reply.Warnings ?? new List<string>());
        var drafts = new List<RetentionAiDraft>();
        foreach (var d in reply.Drafts ?? new List<AgentDraft>())
        {
            var isPermanent = d.Action == RetentionActions.PermanentDelete;
            var policy = new RetentionPolicyUpsertRequest(
                Trim(d.Name, 200) ?? "AI suggested policy",
                Trim(d.Description, 500),
                d.TriggerSource ?? string.Empty,
                d.DurationValue,
                d.DurationUnit ?? RetentionDurationUnits.Days,
                d.Action ?? string.Empty,
                d.MatchType ?? RetentionMatchTypes.All,
                (d.Conditions ?? new List<RetentionConditionDto>()).Take(10).ToList(),
                isPermanent || d.RequireApproval,
                d.NotifyOwner,
                IsEnabled: false,
                AiGenerated: true);
            try
            {
                // The preview checks the draft with the saved-policy rules and counts what it would claim today.
                var preview = await _preview.PreviewAsync(repositoryId, tenantId,
                    new RetentionPreviewRequest(policy with { IsEnabled = true }, null, 1), cancellationToken);
                drafts.Add(new RetentionAiDraft(policy, Trim(d.Reason, 400) ?? string.Empty, Math.Clamp(d.Confidence, 0, 1), preview.Total));
            }
            catch (RetentionValidationException ex)
            {
                _logger.LogInformation("Retention AI draft dropped: {Errors}", string.Join(" ", ex.Errors));
                warnings.Add("A suggestion did not fit this folder and was left out.");
            }
        }

        return new RetentionAiDraftResult(drafts, Trim(reply.Question, 300), warnings.Distinct().ToList())
        {
            Usage = reply.Usage is { } u ? new AiTokenUsage(u.PromptTokens, u.CompletionTokens, u.TotalTokens) : null,
        };
    }

    private static string? Trim(string? value, int max)
    {
        var v = value?.Trim();
        return string.IsNullOrEmpty(v) ? null : v.Length > max ? v[..max] : v;
    }

    private sealed class AgentReply
    {
        public List<AgentDraft>? Drafts { get; set; }
        public string? Question { get; set; }
        public List<string>? Warnings { get; set; }
        public AgentUsage? Usage { get; set; }
    }

    private sealed class AgentUsage
    {
        [System.Text.Json.Serialization.JsonPropertyName("prompt_tokens")]
        public int PromptTokens { get; set; }
        [System.Text.Json.Serialization.JsonPropertyName("completion_tokens")]
        public int CompletionTokens { get; set; }
        [System.Text.Json.Serialization.JsonPropertyName("total_tokens")]
        public int TotalTokens { get; set; }
    }

    private sealed class AgentDraft
    {
        public string? Name { get; set; }
        public string? Description { get; set; }
        public string? TriggerSource { get; set; }
        public int DurationValue { get; set; }
        public string? DurationUnit { get; set; }
        public string? Action { get; set; }
        public string? MatchType { get; set; }
        public List<RetentionConditionDto>? Conditions { get; set; }
        public bool RequireApproval { get; set; }
        public bool NotifyOwner { get; set; }
        public string? Reason { get; set; }
        public double Confidence { get; set; }
    }
}
