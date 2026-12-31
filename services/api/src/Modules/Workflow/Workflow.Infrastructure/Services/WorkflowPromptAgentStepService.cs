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
/// The ticket then moves along the Success route (<c>when</c> SUCCEEDED: an INVOICE, or invoice fields read) or the Failure route
/// (<c>when</c> <c>*</c>: any other document type, or a failed run).
/// </para>
/// <para>
/// A step that keeps its own prompt sends the prompt and its answer format along. Its answer is saved under <c>result</c> (or
/// <c>text</c>); Success means the run worked and every required field was filled, not that something was approved.
/// </para>
/// </summary>
public sealed class WorkflowPromptAgentStepService : IWorkflowPromptAgentStepService
{
    public const string ClassificationStep = "classification";
    public const string OcrToJsonStep = "ocr_to_json";
    /// <summary>The step keeps its own prompt.</summary>
    public const string OwnPromptStep = "own";
    public const string InvoiceLabel = "INVOICE";
    public const string Succeeded = "SUCCEEDED";
    public const string FailedOutcome = "FAILED";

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
    private readonly IAgentOutputMapper? _mapper;
    private readonly IAgentTicketSummaryWriter? _summaryWriter;
    private readonly IAgentStepEnvironment? _env;
    private readonly TimeProvider _time;

    /// <summary>The agent name on the ticket card (summary row) of a Prompt agent step.</summary>
    public const string SummarySlug = "prompt_agent";

    public WorkflowPromptAgentStepService(
        IHttpClientFactory httpClientFactory,
        IWorkflowRepository repository,
        IMediator mediator,
        IApAgentJobProgressService progress,
        IWorkflowApAgentMoveNextService agentValidation,
        IWorkflowJsonStorageService workflowJson,
        IDynamicTableRepository attachments,
        IOptions<AgentsChatOptions> agentsChat,
        ILogger<WorkflowPromptAgentStepService> logger,
        IAgentOutputMapper? mapper = null,
        IAgentTicketSummaryWriter? summaryWriter = null,
        IAgentStepEnvironment? env = null,
        TimeProvider? time = null)
    {
        _mapper = mapper;
        _summaryWriter = summaryWriter;
        _env = env;
        _time = time ?? TimeProvider.System;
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
        var promptStep = (settings is { HasOwnPrompt: true } ? OwnPromptStep : settings?.Step)
            ?? throw new InvalidOperationException($"No prompt is set on the step '{step.Name}'.");

        await ReportAsync(hangfireJobId, $"{WorkflowPromptAgentStep.StatusLabel} ({promptStep}) started", cancellationToken);

        var reads = settings is { HasOwnPrompt: true } ? settings.Reads : null;
        var filePaths = PickFiles(
            await _attachments.GetAttachmentsAsync(args.WorkflowId, args.InstanceId, cancellationToken), reads?.AllFiles == true,
            hasEmailText: reads?.Email == true);
        var filePath = filePaths.Count > 0 ? filePaths[0] : null;
        await ReportAsync(hangfireJobId, filePath == null
            ? $"{WorkflowPromptAgentStep.StatusLabel} ({promptStep}): the ticket has no file; the prompt runs without document text"
            : $"{WorkflowPromptAgentStep.StatusLabel} ({promptStep}): reading {string.Join(", ", filePaths.Select(Path.GetFileName))} and asking the model", cancellationToken);
        var body = BuildChatBody(args, promptStep, filePath, settings, filePaths,
            await TicketInputAsync(args, activityId, args.FormId ?? workflow.FormId, reads, cancellationToken));
        var (result, callError) = await CallAgentAsync(chatUrl, body, args, cancellationToken);

        var status = callError == null ? ReadString(result, "status") ?? "FAILED" : "FAILED";
        var error = callError ?? ReadString(result, "error");
        JsonElement? answerJson = callError == null && TryGet(result, "json", out var json) && json.ValueKind != JsonValueKind.Null
            ? json.Clone()
            : null;

        var (saved, outcome, comment) = promptStep == OwnPromptStep
            ? BuildOwnAnswer(status, error, answerJson, callError == null ? ReadString(result, "text") : null)
            : BuildAnswer(promptStep, status, error, answerJson);
        saved = AgentStepService.WithFinishedAt(saved, _time.GetUtcNow());
        var succeeded = string.Equals(outcome, Succeeded, StringComparison.OrdinalIgnoreCase);
        // The card shows what was found (e.g. CREDIT_NOTE); routing uses SUCCEEDED / FAILED.
        var cardOutcome = TryGet(saved, "classification", out var cls) && ReadString(cls, "documentType") is { Length: > 0 } docType
            ? docType
            : outcome;
        _logger.LogInformation(
            "Prompt agent step {Step} ({PromptStep}) for {InstanceId}: {Outcome}, model {Model}, {OcrChars} OCR characters, {Ms} ms.",
            step.Name, promptStep, args.InstanceId, outcome,
            callError == null ? ReadString(result, "model") : null,
            callError == null && TryGet(result, "ocr_chars", out var oc) && oc.TryGetInt32(out var ocn) ? ocn : 0,
            callError == null && TryGet(result, "ms", out var msv) && msv.TryGetInt32(out var msn) ? msn : 0);
        await ReportAsync(hangfireJobId, $"{WorkflowPromptAgentStep.StatusLabel} ({promptStep}) answered {outcome}", cancellationToken);
        await SaveAnswerAsync(args, step, saved, cancellationToken);
        await SaveSummaryAsync(args, step, activityId, succeeded, cardOutcome, comment, cancellationToken);
        var author = await CommentAuthorAsync(args, cancellationToken);

        // Where to go: the route for this answer; with no routes set, the step's only (or first) action.
        var actions = WorkflowStepActionsHelper.ParseActions(step.ActionsJson)
            .Where(item => !string.IsNullOrWhiteSpace(item.ProceedAction))
            .ToList();
        if (actions.Count == 0)
            await StopAsync(args, author, comment, $"the step '{step.Name}' has no next step to move the ticket to", cancellationToken);

        // A document that is not an invoice is a Failure of the older classification step, but its run did work.
        var runFailed = !succeeded && ReadString(saved, "Classification Status") != Succeeded;
        var targetId = settings!.TargetFor(outcome);
        var action = targetId != null
            ? actions.FirstOrDefault(item => string.Equals(item.ToBlockId, targetId, StringComparison.OrdinalIgnoreCase))
            : null;
        if (action == null)
        {
            if (!MayUseOnlyAction(settings.Routes.Count, actions.Count, runFailed))
                await StopAsync(args, author, comment,
                    $"no {(succeeded ? "Success" : "Failure")} route is set. Set it in the step's Outcome routes, then use Run again on the request", cancellationToken);
            action = actions[0];
        }

        var map = await MapAsync(args, activityId, settings, saved, cancellationToken);
        if (map is { Warnings.Count: > 0 })
            comment += "\nForm notes:" + string.Concat(map.Warnings.Take(10).Select(w => $"\n- {w.Path}: {w.Message}"));

        var moved = await _mediator.Send(
            new MoveToNextStepCommand(
                args.InstanceId,
                activityId,
                Review: action.ProceedAction,
                Comments: comment,
                ActivityUserId: args.UserId,
                FormId: args.FormId ?? workflow.FormId,
                EndWorkflow: false,
                TargetActivityId: action.ToBlockId,
                FormDataFields: map?.FormDataFields,
                FormLineItemsJson: map?.FormLineItemsJson,
                SubmittedFormDataJson: map?.MailboxFormDataJson,
                CommentCreatedBy: author,
                CommentAuthorName: author == null ? null : AgentStepService.AuthorName,
                KeepComment: true),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "Move-next after the Prompt agent failed.");

        _logger.LogInformation(
            "Prompt agent step {Step} ({PromptStep}) answered '{Outcome}' for {InstanceId}; moved to {NextStep}.",
            step.Name, promptStep, outcome, args.InstanceId, moved.NextStepName);
    }

    /// <summary>With no routes set the step's only next step is used, but never after a failed run.</summary>
    internal static bool MayUseOnlyAction(int routes, int actions, bool runFailed) => routes == 0 && actions == 1 && !runFailed;

    /// <summary>
    /// The saved answer of a step with its own prompt. <c>classification</c> and <c>extraction</c> are added when the answer has them,
    /// so a later FTP step can read it like the older steps' answers.
    /// </summary>
    internal static (JsonElement Saved, string Outcome, string Comment) BuildOwnAnswer(
        string status, string? error, JsonElement? json, string? text)
    {
        var ok = string.Equals(status, Succeeded, StringComparison.OrdinalIgnoreCase);
        var outcome = ok ? Succeeded : FailedOutcome;
        var answer = json is { ValueKind: JsonValueKind.Object } ? json : null;
        var saved = new Dictionary<string, object?>
        {
            ["agent"] = "PROMPT_AGENT",
            ["step"] = OwnPromptStep,
            ["Status"] = outcome,
            ["result"] = answer,
            ["text"] = ok && answer == null ? text : null,
            ["ERROR CODE"] = ok ? null : error ?? "The run failed."
        };
        if (ok && answer is { } value)
        {
            if (FirstString(value, "label", "documentType", "document_type", "doc_type") is { } label)
                saved["classification"] = new Dictionary<string, object?>
                {
                    ["documentType"] = label.Trim().ToUpperInvariant(),
                    ["reason"] = FirstString(value, "reason")
                };
            var header = FirstObject(value, "invoice_header", "invoiceHeader");
            var lines = FirstArray(value, "line_items", "lineItems", "Line Item");
            if (header != null || lines != null)
            {
                saved["Extraction Status"] = Succeeded;
                saved["extraction"] = new Dictionary<string, object?> { ["invoiceHeader"] = header, ["lineItems"] = lines };
            }
        }

        var comment = !ok ? $"Prompt agent failed: {error ?? "The run failed."}"
            : answer is { } fields ? $"Prompt agent: answered {fields.EnumerateObject().Count()} field(s)."
            : $"Prompt agent: {(text is { Length: > MaxCommentText } ? text[..MaxCommentText] + "..." : text)}";
        return (JsonSerializer.SerializeToElement(saved, JsonOptions), outcome, comment);
    }

    private const int MaxCommentText = 4000;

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
            // Routing: an invoice is a success; every other type, or a failed run, is a failure.
            var routeOutcome = string.Equals(documentType, InvoiceLabel, StringComparison.OrdinalIgnoreCase) ? Succeeded : FailedOutcome;
            return (saved, routeOutcome, comment);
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

    /// <summary>The answer as form values, by the step's "Fill request fields" mapping (<c>settings.promptAgent.form</c>); null without one.</summary>
    private async Task<AgentMapResult?> MapAsync(
        WorkflowPromptAgentStepJobArgs args, string activityId, WorkflowPromptAgentJson.PromptAgentSettings settings, JsonElement saved,
        CancellationToken cancellationToken)
    {
        if (_mapper == null || settings.Form is not { Mapping.Count: > 0 } form)
            return null;
        try
        {
            return await _mapper.BuildAsync(new AgentMapRequest
            {
                WorkflowId = args.WorkflowId,
                InstanceId = args.InstanceId,
                ActivityId = activityId,
                Settings = new AgentNodeSettings { AgentSlug = SummarySlug, Form = form },
                Output = saved,
                RunId = $"prompt-{args.InstanceId:N}-{activityId}",
                IsRerun = false,
            }, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Prompt agent: the answer for {InstanceId} could not be mapped to the form.", args.InstanceId);
            return null;
        }
    }

    /// <summary>The ticket card of the step (the same summary row the Agent Builder steps write).</summary>
    private async Task SaveSummaryAsync(
        WorkflowPromptAgentStepJobArgs args, WorkflowStep step, string activityId, bool succeeded, string outcome, string comment,
        CancellationToken cancellationToken)
    {
        if (_summaryWriter == null)
            return;
        try
        {
            var now = _time.GetUtcNow();
            var insight = comment.StartsWith("Prompt agent: ", StringComparison.Ordinal) ? comment["Prompt agent: ".Length..] : comment;
            await _summaryWriter.UpsertAsync(new AgentTicketSummaryRow(
                args.InstanceId, activityId, args.WorkflowId, step.Name, SummarySlug, 1, Guid.Empty,
                succeeded ? AgentRunStatuses.Succeeded : AgentRunStatuses.Failed,
                outcome, insight.Length > 120 ? insight[..117] + "..." : insight,
                null, null, null, null, null, null, now, now), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Prompt agent: the ticket card for {InstanceId} could not be saved.", args.InstanceId);
        }
    }

    /// <summary>The "AI Agent" author of the step's comments, or null for the job user.</summary>
    private async Task<Guid?> CommentAuthorAsync(WorkflowPromptAgentStepJobArgs args, CancellationToken cancellationToken)
    {
        if (_env == null)
            return null;
        try
        {
            return await _env.ResolveCommentAuthorAsync(args.TenantId, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Prompt agent: no AI Agent comment author for tenant {TenantId}.", args.TenantId);
            return null;
        }
    }

    /// <summary>The ticket cannot move on: says why on the ticket, then fails the job (it can be retried after the fix).</summary>
    private async Task StopAsync(
        WorkflowPromptAgentStepJobArgs args, Guid? author, string comment, string reason, CancellationToken cancellationToken)
    {
        var text = $"{comment}\nThe ticket stays on this step: {reason}.";
        if (_env != null)
        {
            try
            {
                await _env.AddCommentAsync(args.WorkflowId, args.InstanceId, text, author ?? args.UserId, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Prompt agent: the stop comment for {InstanceId} could not be saved.", args.InstanceId);
            }
        }

        throw new InvalidOperationException($"{WorkflowPromptAgentStep.StatusLabel}: {reason}. {comment}");
    }

    internal static string BuildChatBody(
        WorkflowPromptAgentStepJobArgs args, string promptStep, string? filePath, WorkflowPromptAgentJson.PromptAgentSettings? settings = null,
        IReadOnlyList<string>? filePaths = null, TicketInput? input = null)
    {
        var payload = new Dictionary<string, object?>
        {
            ["prompt_step"] = promptStep,
            ["tenant_id"] = args.TenantId.ToString("D"),
            ["workflow_id"] = args.WorkflowId.ToString("D"),
            ["instance_id"] = args.InstanceId.ToString("D"),
            ["filepath"] = filePath,
            ["pageno"] = "-1"
        };
        if (promptStep == OwnPromptStep)
        {
            payload["prompt_text"] = settings?.Prompt;
            payload["model"] = settings?.Model;
            payload["output_format"] = settings?.Format;
            payload["filepaths"] = filePaths;
            payload["pages"] = settings?.Reads?.Pages;
            payload["form_fields"] = input?.FormFields.Select(f => new { label = f.Key, value = f.Value });
            payload["email"] = input?.Email;
        }

        return JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["session_id"] = $"prompt-agent-{args.InstanceId:N}",
            ["intent"] = "prompt",
            ["message"] = $"Run the {promptStep} prompt.",
            ["payload"] = payload
        }, JsonOptions);
    }

    private async Task<(JsonElement Result, string? Error)> CallAgentAsync(
        string chatUrl,
        string body,
        WorkflowPromptAgentStepJobArgs args,
        CancellationToken cancellationToken)
    {
        try
        {
            var client = _httpClientFactory.CreateClient(nameof(WorkflowPromptAgentStepService));
            using var response = await PostWithRetryAsync(client, chatUrl, body, _time, cancellationToken);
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

    /// <summary>Tries again (after 2 and 8 seconds) when the agents service cannot be reached or answers with a server error.</summary>
    internal static async Task<HttpResponseMessage> PostWithRetryAsync(
        HttpClient client, string url, string body, TimeProvider time, CancellationToken cancellationToken)
    {
        foreach (var wait in new[] { 2, 8 })
        {
            try
            {
                using var content = new StringContent(body, Encoding.UTF8, "application/json");
                var response = await client.PostAsync(url, content, cancellationToken);
                if ((int)response.StatusCode < 500)
                    return response;
                response.Dispose();
            }
            catch (HttpRequestException) when (!cancellationToken.IsCancellationRequested)
            {
                // Not reachable right now: the next try, or the last one below, reports it.
            }

            await Task.Delay(TimeSpan.FromSeconds(wait), time, cancellationToken);
        }

        using var lastContent = new StringContent(body, Encoding.UTF8, "application/json");
        return await client.PostAsync(url, lastContent, cancellationToken);
    }

    /// <summary>At most this many files are read in one run.</summary>
    private const int MaxFiles = 5;

    /// <summary>
    /// The newest document of the ticket, or its newest five. The original email (.eml) is read only when there is no other file and
    /// the step does not get the email's text already.
    /// </summary>
    internal static IReadOnlyList<string> PickFiles(IEnumerable<WorkflowAttachmentRowDto> rows, bool all, bool hasEmailText = false)
    {
        var files = rows.Where(row => !string.IsNullOrWhiteSpace(row.FilePath)).OrderByDescending(row => row.CreatedAtUtc).ToList();
        var documents = files.Where(row => !IsEmail(row.FileName) && !IsEmail(row.FilePath)).Take(all ? MaxFiles : 1).ToList();
        return (documents.Count > 0 || hasEmailText ? documents : files.Take(1)).Select(row => row.FilePath!).ToList();
    }

    private static bool IsEmail(string? name) => name?.EndsWith(".eml", StringComparison.OrdinalIgnoreCase) == true;

    internal sealed record TicketInput(
        IReadOnlyList<KeyValuePair<string, string>> FormFields, IReadOnlyDictionary<string, string>? Email);

    private static readonly string[] EmailValues = ["subject", "from", "body"];

    /// <summary>The form fields and the email of the ticket, when the step reads them.</summary>
    private async Task<TicketInput?> TicketInputAsync(
        WorkflowPromptAgentStepJobArgs args, string activityId, string? formId, WorkflowPromptAgentJson.Reads? reads, CancellationToken cancellationToken)
    {
        if (_env == null || reads is not ({ Form: true } or { Email: true })
            || await _env.LoadAsync(args.WorkflowId, args.InstanceId, activityId, formId, cancellationToken) is not { } context)
            return null;

        var fields = reads.Form
            ? WorkflowClassificationStepService.ChosenFields(
                await _env.LoadFormAnswersAsync(context, args.WorkflowId, cancellationToken), reads.Fields)
            : [];
        if (!reads.Email)
            return new TicketInput(fields, null);
        var values = await _env.LoadTicketValuesAsync(
            context, args.InstanceId, EmailValues.Select(name => "ticket." + name).ToArray(), cancellationToken);
        return new TicketInput(fields, values.ToDictionary(v => v.Key["ticket.".Length..], v => v.Value));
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
