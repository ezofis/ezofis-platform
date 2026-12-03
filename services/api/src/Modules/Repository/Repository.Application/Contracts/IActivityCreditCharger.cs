namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// Consumes billing credits for an AI action that already succeeded (OCR, intelligent upload, ...).
/// Implemented in the API host over the Billing module; a failed charge never fails the action.
/// </summary>
public interface IActivityCreditCharger
{
    Task<bool> TryConsumeAsync(
        Guid tenantId,
        Guid? userId,
        string activityType,
        string subActivity,
        string remarks,
        int credit = 1,
        string? identify = null,
        CancellationToken cancellationToken = default);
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

    /// <summary>
    /// Credits per charged AI action until the token-based rule is agreed: a flat 1 for every feature.
    /// Change it here (or per feature below) when the rule is decided.
    /// </summary>
    public const int DefaultCredit = 1;

    public const string OcrActivity = "OCR Agent";
    public const string OcrSubActivity = "AI OCR";
    public const string IntelligentUploadActivity = "Intelligent Upload";
    public const string IntelligentUploadSubActivity = "DocumentClassification";
    public const int OcrCredit = DefaultCredit;
    public const int IntelligentUploadCredit = DefaultCredit;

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
}
