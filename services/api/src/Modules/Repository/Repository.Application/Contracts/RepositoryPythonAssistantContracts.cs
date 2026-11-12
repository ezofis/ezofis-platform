namespace SaaSApp.Repository.Application.Contracts;

public sealed class RepositoryAssistantSearchRequest
{
    public string ActionFrom { get; set; } = "Repository";
    public string Query { get; set; } = string.Empty;
    public Guid? SpecificId { get; set; }
    public Guid? TenantId { get; set; }
}

public sealed class RepositoryAssistantChatbotRequest
{
    public string ActionFrom { get; set; } = "Repository";
    public string Message { get; set; } = string.Empty;
    public Guid? SpecificId { get; set; }
    public Guid? TenantId { get; set; }
    /// <summary>
    /// Optional conversation id from the browser. The controller scopes it to the signed-in
    /// user before it reaches agents; when omitted a new <c>repo-assistant-*</c> id is generated,
    /// so the message has no history.
    /// </summary>
    public string? SessionId { get; set; }
    /// <summary>Optional. Prefer Authorization header; if set, forwarded in body to Python.</summary>
    public string? Token { get; set; }
    /// <summary>Optional file attached in the chat, used by actions such as "start this workflow".</summary>
    public RepositoryAssistantUploadFile? UploadFile { get; set; }
    /// <summary>
    /// Optional. While the chat guides the Report Builder: the builder's current draft
    /// (name, columns, filters, schedule, preview row count), passed through to agents as is.
    /// </summary>
    public System.Text.Json.JsonElement? ReportDraft { get; set; }
    /// <summary>Optional. An event from the screen the chat opened, e.g. <c>report_ready</c>.</summary>
    public string? ClientEvent { get; set; }
    /// <summary>
    /// Optional. <c>manual</c> (ask before each step, the default) or <c>auto</c> (the chat runs
    /// the steps of an upload, workflow start, report or dashboard without asking).
    /// </summary>
    public string? RunMode { get; set; }
}

public sealed class RepositoryAssistantUploadFile
{
    public string FileName { get; set; } = string.Empty;
    public string ContentBase64 { get; set; } = string.Empty;
    public string? ContentType { get; set; }
}

public sealed class RepositoryAssistantConfirmRequest
{
    /// <summary>The chat's conversation id; the controller scopes it to the signed-in user.</summary>
    public string? SessionId { get; set; }
}

public sealed record RepositoryPythonProxyResult(
    int StatusCode,
    string? ContentType,
    string Body);

public interface IRepositoryPythonAssistantClient
{
    Task<RepositoryPythonProxyResult> SearchAsync(
        RepositoryAssistantSearchRequest request,
        CancellationToken cancellationToken = default);

    Task<RepositoryPythonProxyResult> ChatbotAsync(
        RepositoryAssistantChatbotRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Runs a chatbot action the user confirmed. The user's token goes along so the
    /// action runs as that user; agents use it for this call only.
    /// </summary>
    Task<RepositoryPythonProxyResult> ConfirmActionAsync(
        string actionId,
        string sessionId,
        string? userAuthorization,
        CancellationToken cancellationToken = default);
}
