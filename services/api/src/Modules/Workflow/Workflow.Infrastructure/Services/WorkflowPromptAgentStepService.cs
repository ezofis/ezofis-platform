using System.Text;
using System.Text.Json;
using MediatR;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The Prompt agent step (stage type <c>PROMPT_AGENT</c>). When a ticket arrives on the step, this sends the ticket's newest file
/// to the agents' coded Prompt agent (<c>/chat</c>, intent <c>prompt</c>, <c>prompt_step</c> from the step settings). The agent
/// reads the prompt saved for this tenant, workflow and step, runs OCR and one model call, and answers with JSON.
/// <para>
/// The answer is saved on the ticket (agent data validation, type <c>PROMPT_AGENT</c>) in the shape the FTP step reads:
/// <c>{ "classification": { "documentType": … } }</c> for <c>classification</c> and
/// <c>{ "Extraction Status": …, "extraction": { "invoiceHeader": …, "lineItems": … } }</c> for <c>ocr_to_json</c>.
/// The ticket then moves along the route whose <c>when</c> holds the answer (the label, or SUCCEEDED / FAILED).
/// </para>
/// </summary>
public sealed class WorkflowPromptAgentStepService : IWorkflowPromptAgentStepService
{
    public const string ClassificationStep = "classification";
    public const string OcrToJsonStep = "ocr_to_json";

    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = null };

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IWorkflowRepository _repository;
    private readonly IMediator _mediator;
    private readonly IApAgentJobProgressService _progress;
    private readonly IWorkflowApAgentMoveNextService _agentValidation;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IDynamicTableRepository _attachments;
    private readonly AgentsChatOptions _agentsChat;
    private readonly ILogger<WorkflowPromptAgentStepService> _logger;

    public WorkflowPromptAgentStepService(
        IHttpClientFactory httpClientFactory,
        IWorkflowRepository repository,
        IMediator mediator,
        IApAgentJobProgressService progress,
        IWorkflowApAgentMoveNextService agentValidation,
        IWorkflowJsonStorageService workflowJson,
        IDynamicTableRepository attachments,
        IOptions<AgentsChatOptions> agentsChat,
        ILogger<WorkflowPromptAgentStepService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _repository = repository;
        _mediator = mediator;
        _progress = progress;
        _agentValidation = agentValidation;
        _workflowJson = workflowJson;
        _attachments = attachments;
        _agentsChat = agentsChat.Value;
        _logger = logger;
    }

    public async Task ExecuteAsync(WorkflowPromptAgentStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default)
    {
        var workflow = await _repository.GetByIdWithStepsAsync(args.WorkflowId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow not found.");
        var steps = workflow.Steps.OrderBy(step => step.Order).ToList();
        var step = steps.FirstOrDefault(item => SameActivity(item, args.ActivityId));
        if (!WorkflowPromptAgentStep.IsPromptAgentStep(step))
            return;

        // A retry that comes after the ticket was moved on does nothing.
        if (await _repository.GetInstanceByIdAsync(args.InstanceId, cancellationToken) is not { } instance)
            return;
        var stepInstance = WorkflowStepTransitionHelper.FindStepInstance(instance, step!.Id);
        if (stepInstance == null || instance.CurrentStepInstanceId != stepInstance.Id)
        {
            _logger.LogInformation("Prompt agent step {ActivityId}: ticket {InstanceId} is no longer on the step.", args.ActivityId, args.InstanceId);
            return;
        }

        var chatUrl = _agentsChat.ResolveChatUrl();
        if (string.IsNullOrWhiteSpace(chatUrl))
            throw new InvalidOperationException("Agents:ChatUrl is not configured.");

        var activityId = AgentStepDetector.ActivityIdOf(step);
        var settings = WorkflowPromptAgentJson.TryRead(
            await _workflowJson.GetWorkflowJsonAsync(args.WorkflowId, cancellationToken), activityId);
        var promptStep = settings?.Step
            ?? throw new InvalidOperationException($"No prompt step is set on the step '{step.Name}'.");

        await ReportAsync(hangfireJobId, $"{WorkflowPromptAgentStep.StatusLabel} ({promptStep}) started", cancellationToken);

        var filePath = await LatestFilePathAsync(args, cancellationToken);
        var body = BuildChatBody(args, promptStep, filePath);
        var (result, callError) = await CallAgentAsync(chatUrl, body, args, cancellationToken);

        var status = callError == null ? ReadString(result, "status") ?? "FAILED" : "FAILED";
        var error = callError ?? ReadString(result, "error");
        JsonElement? answerJson = callError == null && TryGet(result, "json", out var json) && json.ValueKind != JsonValueKind.Null
            ? json.Clone()
            : null;

        var (saved, outcome, comment) = BuildAnswer(promptStep, status, error, answerJson);
        await SaveAnswerAsync(args, step, saved, cancellationToken);

        // Where to go: the route for this answer; with no routes set, the step's only (or first) action.
        var actions = WorkflowStepActionsHelper.ParseActions(step.ActionsJson)
            .Where(item => !string.IsNullOrWhiteSpace(item.ProceedAction))
            .ToList();
        if (actions.Count == 0)
            throw new InvalidOperationException($"The step '{step.Name}' has no action to move the ticket on.");

        var targetId = settings.TargetFor(outcome);
        var action = targetId != null
            ? actions.FirstOrDefault(item => string.Equals(item.ToBlockId, targetId, StringComparison.OrdinalIgnoreCase))
            : null;
        if (action == null)
        {
            if (settings.Routes.Count > 0 || actions.Count > 1)
                throw new InvalidOperationException(
                    $"{WorkflowPromptAgentStep.StatusLabel}: no route for the answer '{outcome}' on the step '{step.Name}'. {comment}");
            action = actions[0];
        }

        var moved = await _mediator.Send(
            new MoveToNextStepCommand(
                args.InstanceId,
                activityId,
                Review: action.ProceedAction,
                Comments: comment,
                ActivityUserId: args.UserId,
                FormId: args.FormId ?? workflow.FormId,
                EndWorkflow: false,
                TargetActivityId: action.ToBlockId),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "Move-next after the Prompt agent failed.");

        _logger.LogInformation(
            "Prompt agent step {Step} ({PromptStep}) answered '{Outcome}' for {InstanceId}; moved to {NextStep}.",
            step.Name, promptStep, outcome, args.InstanceId, moved.NextStepName);
    }

    /// <summary>The saved answer (FTP step shape), the routing outcome and the ticket comment.</summary>
    internal static (JsonElement Saved, string Outcome, string Comment) BuildAnswer(
        string promptStep, string status, string? error, JsonElement? json)
    {
        var ok = string.Equals(status, "SUCCEEDED", StringComparison.OrdinalIgnoreCase) && json is { ValueKind: JsonValueKind.Object };
        if (string.Equals(promptStep, ClassificationStep, StringComparison.OrdinalIgnoreCase))
        {
            var label = ok ? FirstString(json!.Value, "label", "documentType", "document_type", "doc_type") : null;
            var reason = ok ? FirstString(json!.Value, "reason") : null;
            var documentType = string.IsNullOrWhiteSpace(label) ? "FAILED" : label.Trim().ToUpperInvariant();
            var saved = JsonSerializer.SerializeToElement(new Dictionary<string, object?>
            {
                ["agent"] = "PROMPT_AGENT",
                ["step"] = promptStep,
                ["Classification Status"] = ok && label != null ? "SUCCEEDED" : "FAILED",
                ["classification"] = new Dictionary<string, object?> { ["documentType"] = documentType, ["reason"] = reason },
                ["ERROR CODE"] = ok && label != null ? null : error ?? "No label in the answer."
            }, JsonOptions);
            var comment = ok && label != null
                ? $"Prompt agent: {documentType}{(string.IsNullOrWhiteSpace(reason) ? "" : $" ({reason})")}"
                : $"Prompt agent failed: {error ?? "No label in the answer."}";
            return (saved, documentType, comment);
        }

        JsonElement? header = null;
        JsonElement? lines = null;
        if (ok)
        {
            header = FirstObject(json!.Value, "invoice_header", "invoiceHeader");
            lines = FirstArray(json!.Value, "line_items", "lineItems", "Line Item");
        }

        var extracted = ok && (header != null || lines != null);
        var extractionStatus = extracted ? "SUCCEEDED" : "FAILED";
        var answer = JsonSerializer.SerializeToElement(new Dictionary<string, object?>
        {
            ["agent"] = "PROMPT_AGENT",
            ["step"] = promptStep,
            ["Extraction Status"] = extractionStatus,
            ["extraction"] = new Dictionary<string, object?> { ["invoiceHeader"] = header, ["lineItems"] = lines },
            ["result"] = json,
            ["ERROR CODE"] = extracted ? null : error ?? "No invoice_header or line_items in the answer."
        }, JsonOptions);
        var note = extracted
            ? $"Prompt agent: extracted {(lines is { } l ? l.GetArrayLength() : 0)} line item(s)."
            : $"Prompt agent failed: {error ?? "No invoice_header or line_items in the answer."}";
        return (answer, extractionStatus, note);
    }

    internal static string BuildChatBody(WorkflowPromptAgentStepJobArgs args, string promptStep, string? filePath) =>
        JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["session_id"] = $"prompt-agent-{args.InstanceId:N}",
            ["intent"] = "prompt",
            ["message"] = $"Run the {promptStep} prompt.",
            ["payload"] = new Dictionary<string, object?>
            {
                ["prompt_step"] = promptStep,
                ["tenant_id"] = args.TenantId.ToString("D"),
                ["workflow_id"] = args.WorkflowId.ToString("D"),
                ["instance_id"] = args.InstanceId.ToString("D"),
                ["filepath"] = filePath,
                ["pageno"] = "-1"
            }
        }, JsonOptions);

    private async Task<(JsonElement Result, string? Error)> CallAgentAsync(
        string chatUrl,
        string body,
        WorkflowPromptAgentStepJobArgs args,
        CancellationToken cancellationToken)
    {
        try
        {
            var client = _httpClientFactory.CreateClient(nameof(WorkflowPromptAgentStepService));
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var response = await client.PostAsync(chatUrl, content, cancellationToken);
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"agents returned {(int)response.StatusCode}: {(text.Length > 300 ? text[..300] : text)}");
            using var doc = JsonDocument.Parse(text);
            if (!TryGet(doc.RootElement, "prompt_result", out var result) || result.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException("agents answered without prompt_result.");
            return (result.Clone(), null);
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested
            && ex is HttpRequestException or TaskCanceledException or InvalidOperationException or JsonException)
        {
            _logger.LogWarning(ex, "Prompt agent call failed for instance {InstanceId}.", args.InstanceId);
            var message = ex is TaskCanceledException ? "no answer in time" : ex.Message;
            return (default, message.Length > 300 ? message[..300] : message);
        }
    }

    private async Task<string?> LatestFilePathAsync(WorkflowPromptAgentStepJobArgs args, CancellationToken cancellationToken)
    {
        var rows = await _attachments.GetAttachmentsAsync(args.WorkflowId, args.InstanceId, cancellationToken);
        return rows
            .Where(row => !string.IsNullOrWhiteSpace(row.FilePath))
            .OrderByDescending(row => row.CreatedAtUtc)
            .Select(row => row.FilePath)
            .FirstOrDefault();
    }

    private async Task SaveAnswerAsync(
        WorkflowPromptAgentStepJobArgs args,
        WorkflowStep step,
        JsonElement answer,
        CancellationToken cancellationToken)
    {
        try
        {
            await _agentValidation.SaveAgentValidationAsync(
                args.WorkflowId,
                args.InstanceId,
                step,
                args.UserId,
                new MoveToNextStepApAgentPayload(
                    TransactionId: null,
                    InstanceId: args.InstanceId,
                    AiAgentResponseJson: answer.GetRawText(),
                    AiAgentHtml: null,
                    RepositoryItemId: null,
                    RepositoryId: null,
                    FormId: args.FormId,
                    FormEntryId: null),
                legacyTransactionId: null,
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Prompt agent: the answer for {InstanceId} could not be saved.", args.InstanceId);
        }
    }

    private async Task ReportAsync(string jobId, string message, CancellationToken cancellationToken)
    {
        try
        {
            await _progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("PROCESSING", message), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Prompt agent progress update failed for job {JobId}.", jobId);
        }
    }

    private static bool SameActivity(WorkflowStep step, string activityId) =>
        string.Equals(AgentStepDetector.ActivityIdOf(step), activityId, StringComparison.OrdinalIgnoreCase);

    private static bool TryGet(JsonElement obj, string name, out JsonElement value)
    {
        value = default;
        if (obj.ValueKind != JsonValueKind.Object)
            return false;
        foreach (var property in obj.EnumerateObject())
        {
            if (string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                value = property.Value;
                return true;
            }
        }

        return false;
    }

    private static string? ReadString(JsonElement obj, string name) =>
        TryGet(obj, name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static string? FirstString(JsonElement obj, params string[] names) =>
        names.Select(name => ReadString(obj, name)).FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));

    private static JsonElement? FirstObject(JsonElement obj, params string[] names)
    {
        foreach (var name in names)
            if (TryGet(obj, name, out var v) && v.ValueKind == JsonValueKind.Object)
                return v.Clone();
        return null;
    }

    private static JsonElement? FirstArray(JsonElement obj, params string[] names)
    {
        foreach (var name in names)
            if (TryGet(obj, name, out var v) && v.ValueKind == JsonValueKind.Array)
                return v.Clone();
        return null;
    }
}
