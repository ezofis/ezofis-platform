namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// Consumes billing credits for an AI action that already succeeded (OCR, intelligent upload, ...).
/// Implemented in the API host over the Billing module; a failed charge never fails the action.
/// The credits come from the tokens the AI used: <see cref="ActivityCreditTypes.CreditsForTokens"/>.
/// </summary>
public interface IActivityCreditCharger
{
    /// <param name="usage">Tokens the AI used for this action, as the agents service reported them
    /// (<see cref="AiTokenUsage.FromAgentJson"/>); <c>null</c> when it reported none.</param>
    Task<bool> TryConsumeAsync(
        Guid tenantId,
        Guid? userId,
        string activityType,
        string subActivity,
        string remarks,
        AiTokenUsage? usage,
        string? identify = null,
        CancellationToken cancellationToken = default);
}

/// <summary>Tokens one AI action used: input (prompt), output (completion) and their total.</summary>
public sealed record AiTokenUsage(int InputTokens, int OutputTokens, int TotalTokens)
{
    /// <summary>The total, or input + output when the agent sent no total.</summary>
    public int Tokens => TotalTokens > 0 ? TotalTokens : InputTokens + OutputTokens;

    /// <summary>Two usages added together (e.g. an OCR retry); <c>null</c> + <c>null</c> stays <c>null</c>.</summary>
    public static AiTokenUsage? Add(AiTokenUsage? a, AiTokenUsage? b) =>
        a is null ? b
        : b is null ? a
        : new AiTokenUsage(a.InputTokens + b.InputTokens, a.OutputTokens + b.OutputTokens, a.Tokens + b.Tokens);

    /// <summary>
    /// Reads <c>token_usage</c> (the agents <c>/chat</c> envelope) or <c>usage</c> from an agents response:
    /// <c>{"prompt_tokens":..,"completion_tokens":..,"total_tokens":..}</c>. Looks at the top level first, then one
    /// level down (e.g. inside <c>report_result</c>). <c>null</c> when the body is not JSON or carries no tokens.
    /// </summary>
    public static AiTokenUsage? FromAgentJson(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return null;
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(body);
            return FromElement(doc.RootElement);
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    /// <inheritdoc cref="FromAgentJson"/>
    public static AiTokenUsage? FromElement(System.Text.Json.JsonElement root)
    {
        if (root.ValueKind != System.Text.Json.JsonValueKind.Object)
            return null;
        if (ReadUsage(root) is { } top)
            return top;
        foreach (var property in root.EnumerateObject())
        {
            if (property.Value.ValueKind == System.Text.Json.JsonValueKind.Object && ReadUsage(property.Value) is { } nested)
                return nested;
        }

        return null;
    }

    private static AiTokenUsage? ReadUsage(System.Text.Json.JsonElement obj)
    {
        foreach (var name in new[] { "token_usage", "tokenUsage", "usage" })
        {
            if (!obj.TryGetProperty(name, out var u) || u.ValueKind != System.Text.Json.JsonValueKind.Object)
                continue;
            var input = ReadInt(u, "prompt_tokens", "promptTokens", "input_tokens", "inputTokens");
            var output = ReadInt(u, "completion_tokens", "completionTokens", "output_tokens", "outputTokens");
            var total = ReadInt(u, "total_tokens", "totalTokens");
            if (input + output + total > 0)
                return new AiTokenUsage(input, output, total);
        }

        return null;
    }

    private static int ReadInt(System.Text.Json.JsonElement obj, params string[] names)
    {
        foreach (var name in names)
        {
            if (obj.TryGetProperty(name, out var v) && v.ValueKind == System.Text.Json.JsonValueKind.Number && v.TryGetInt32(out var n))
                return Math.Max(0, n);
        }

        return 0;
    }
}

public static class ActivityCreditTypes
{
    /// <summary>
    /// Ledger <c>identifyTable</c> for a repository file: <c>repository.items/{repositoryId}[/{itemId}]</c>,
    /// so usage reports can name and open the file.
    /// </summary>
    public static string RepositoryItem(Guid? repositoryId, Guid? itemId = null) =>
        repositoryId is null ? "repository.items"
        : itemId is null ? $"repository.items/{repositoryId:D}"
        : $"repository.items/{repositoryId:D}/{itemId:D}";

    /// <summary>The credit rule: 1 credit for every 2,000 tokens (input + output), rounded up.</summary>
    public const int TokensPerCredit = 2000;

    /// <summary>
    /// Charged when the AI answered but the agents service reported no tokens (an older agent, a cached answer
    /// it did not count). Keeps such actions at the old flat 1 credit instead of free.
    /// </summary>
    public const int DefaultCredit = 1;

    /// <summary>
    /// Credits for an AI action: <c>ceil(tokens / 2,000)</c> (1-2,000 tokens = 1, 2,001-4,000 = 2, ...);
    /// <see cref="DefaultCredit"/> when no tokens were reported. Same rule as the agents service
    /// (<c>app/core/credit_rule.py</c>); keep the two in step.
    /// </summary>
    public static int CreditsForTokens(AiTokenUsage? usage) =>
        usage is { Tokens: > 0 } u ? (int)Math.Ceiling(u.Tokens / (double)TokensPerCredit) : DefaultCredit;

    public const string OcrActivity = "OCR Agent";
    public const string OcrSubActivity = "AI OCR";
    public const string IntelligentUploadActivity = "Intelligent Upload";
    public const string IntelligentUploadSubActivity = "DocumentClassification";

    public const string AssistantActivity = "Folders AI Assistant";
    public const string AssistantChatbotSubActivity = "Chatbot";
    public const string AssistantSearchSubActivity = "AI Search";
    public const string ReportAgentActivity = "Report Agent";
    public const string ReportPromptSubActivity = "Report Prompt";
    public const string ReportRunSubActivity = "Report Run";
    public const string InsightActivity = "AI Insights";
    public const string ApDashboardInsightSubActivity = "AP Dashboard";
    public const string WorkflowInsightSubActivity = "Workflow";
    public const string DashboardActivity = "AI Dashboard";
    public const string DashboardPromptsSubActivity = "Prompts";
    public const string DashboardSchemaSubActivity = "Schema";
    public const string DashboardDataSubActivity = "Data";
    public const string RetentionActivity = "Retention Agent";
    public const string RetentionDraftSubActivity = "Policy Draft";
    public const string TableActivity = "Table Agent";
    public const string TableDraftSubActivity = "Table Draft";
}
