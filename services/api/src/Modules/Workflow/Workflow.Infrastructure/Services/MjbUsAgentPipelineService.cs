using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MediatR;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Classification, then OCR and FTP only when the document is an invoice.
/// Each agent response is written onto the MJB_US form. A non-invoice closes the ticket.
/// </summary>
public sealed class MjbUsAgentPipelineService : IMjbUsAgentPipelineService
{
    private const string EnvType = "live";
    private const string FtpModel = "OpenAI GPT-4.1";
    private const string ConnectorName = "FTP";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IWorkflowRepository _repository;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IMediator _mediator;
    private readonly IApAgentJobProgressService _progress;
    private readonly IWorkflowApAgentMoveNextService _agentValidation;
    private readonly AgentsChatOptions _agentsChat;
    private readonly ILogger<MjbUsAgentPipelineService> _logger;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IMjbUsAgentJobClient _jobs;

    public MjbUsAgentPipelineService(
        IHttpClientFactory httpClientFactory,
        IWorkflowRepository repository,
        ITenantConnectionProvider connectionProvider,
        IMediator mediator,
        IApAgentJobProgressService progress,
        IWorkflowApAgentMoveNextService agentValidation,
        IOptions<AgentsChatOptions> agentsChat,
        ILogger<MjbUsAgentPipelineService> logger,
        IWorkflowJsonStorageService workflowJson,
        IMjbUsAgentJobClient jobs)
    {
        _workflowJson = workflowJson;
        _jobs = jobs;
        _httpClientFactory = httpClientFactory;
        _repository = repository;
        _connectionProvider = connectionProvider;
        _mediator = mediator;
        _progress = progress;
        _agentValidation = agentValidation;
        _agentsChat = agentsChat.Value;
        _logger = logger;
    }

    public async Task ExecuteAsync(MjbUsAgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default)
    {
        // One run at a time per request: an automatic retry and a Retry click (or a job Hangfire restarts after a
        // server restart) never work on the same request together, so its file is never uploaded twice at once.
        // The lock is held by this database session and is released when the run ends or the connection drops.
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var lockConnection = new NpgsqlConnection(connectionString);
        await lockConnection.OpenAsync(cancellationToken);
        var lockKey = RunLockKey(args.InstanceId);
        await using (var take = new NpgsqlCommand("SELECT pg_try_advisory_lock(@Key)", lockConnection))
        {
            take.Parameters.AddWithValue("@Key", lockKey);
            if (await take.ExecuteScalarAsync(cancellationToken) is not true)
            {
                _logger.LogInformation(
                    "MJB_US job for {InstanceId}: another run of this request is in progress; this one stops.",
                    args.InstanceId);
                await ReportAsync(hangfireJobId, "COMPLETED", "Another run of this request is in progress", 100, cancellationToken);
                return;
            }
        }

        try
        {
            await RunAsync(args, hangfireJobId, cancellationToken);
        }
        finally
        {
            try
            {
                await using var release = new NpgsqlCommand("SELECT pg_advisory_unlock(@Key)", lockConnection);
                release.Parameters.AddWithValue("@Key", lockKey);
                await release.ExecuteScalarAsync(CancellationToken.None);
            }
            catch (NpgsqlException ex)
            {
                // Closing the connection releases the lock anyway.
                _logger.LogDebug(ex, "MJB_US: run lock of {InstanceId} was released by closing the connection.", args.InstanceId);
            }
        }
    }

    /// <summary>The database lock key of one request's run (the same request always gives the same key).</summary>
    internal static long RunLockKey(Guid instanceId)
    {
        var bytes = instanceId.ToByteArray();
        return BitConverter.ToInt64(bytes, 0) ^ BitConverter.ToInt64(bytes, 8);
    }

    private async Task RunAsync(MjbUsAgentJobArgs args, string hangfireJobId, CancellationToken cancellationToken)
    {
        if (!MjbUsAgent.IsThisWorkflow(args.WorkflowId, args.TenantId))
            throw new InvalidOperationException("MJB_US agent job was queued for a different workflow.");

        var chatUrl = _agentsChat.ResolveChatUrl();
        if (string.IsNullOrWhiteSpace(chatUrl))
            throw new InvalidOperationException("Agents:ChatUrl is not configured.");

        var workflow = await _repository.GetByIdWithStepsAsync(args.WorkflowId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow not found.");
        var steps = workflow.Steps.OrderBy(step => step.Order).ToList();
        var formId = string.IsNullOrWhiteSpace(args.FormId) ? workflow.FormId : args.FormId;
        if (string.IsNullOrWhiteSpace(formId))
            formId = MjbUsAgent.FormId.ToString("D");

        var activityId = args.ActivityId;
        var fields = MailFields(args);
        var current = steps.FirstOrDefault(step => MjbUsAgent.SameActivity(step, activityId));
        if (current != null && string.Equals(current.StageType, "START", StringComparison.OrdinalIgnoreCase))
        {
            activityId = await MoveByReviewAsync(
                args, steps, activityId, "Submit", fields, formId, "MJB mail", cancellationToken)
                ?? activityId;
            current = steps.FirstOrDefault(step => MjbUsAgent.SameActivity(step, activityId));
        }

        // A retry that comes after the step was already finished (by another retry) does nothing,
        // so a file is never uploaded twice.
        if (current != null
            && await _repository.GetInstanceByIdAsync(args.InstanceId, cancellationToken) is { } instance
            && WorkflowStepTransitionHelper.FindStepInstance(instance, current.Id) is { } stepInstance
            && stepInstance.Status is StepInstanceStatus.Completed or StepInstanceStatus.Skipped)
        {
            _logger.LogInformation(
                "MJB_US job for {InstanceId}: step {Step} is already done; nothing to run.", args.InstanceId, current.Name);
            await ReportAsync(hangfireJobId, "COMPLETED", $"{current.Name} was already done", 100, cancellationToken);
            return;
        }

        // A retry starts at the step where the request stopped and reuses what the earlier steps saved.
        var stage = current == null ? MjbUsAgent.Classification : MjbUsAgent.Kind(current);
        if (stage is not (MjbUsAgent.Ocr or MjbUsAgent.Ftp))
            stage = MjbUsAgent.Classification;

        var documentType = "UNKNOWN";
        string? ocrText = null;
        JsonElement ocr = default;
        var pythonFailed = false;
        // Automatic tries already used for the step this job starts at; a step that works resets it.
        var attempt = args.Attempt;

        if (stage == MjbUsAgent.Classification)
        {
            await ReportAsync(hangfireJobId, "PROCESSING", $"{MjbUsAgent.ClassificationLabel} started", 15, cancellationToken);
            var (classification, callError) = await CallAgentAsync(
                chatUrl, BuildClassificationBody(args, activityId), MjbUsAgent.ClassificationLabel, args, cancellationToken);
            if (callError != null)
            {
                // The call broke: the request stays on Classification, tries again by itself, then waits for Retry.
                await SaveAgentJsonAsync(
                    args, steps, activityId,
                    FailureJson("Classification Status", MjbUsForm.StatusFailed, callError),
                    formId, cancellationToken);
                await RetryLaterOrStopAsync(
                    args, attempt, hangfireJobId, activityId, MjbUsAgent.ClassificationLabel, callError,
                    MjbRetry.AgentDelays, cancellationToken);
                return;
            }

            if (string.IsNullOrWhiteSpace(ReadString(classification, "ocr_text")))
            {
                // No text was read from the file. Most often the OCR service failed for a while, so the request stays
                // on Classification, tries again by itself, then waits for Retry instead of going to FTP Unprocessed.
                var noTextError = ReadString(classification, "ERROR CODE")
                    ?? ReadString(classification, "ERROR")
                    ?? "Classification did not return OCR text.";
                await SaveAgentJsonAsync(
                    args, steps, activityId,
                    FailureJson("Classification Status", MjbUsForm.StatusFailed, noTextError),
                    formId, cancellationToken);
                await RetryLaterOrStopAsync(
                    args, attempt, hangfireJobId, activityId, MjbUsAgent.ClassificationLabel, noTextError,
                    MjbRetry.AgentDelays, cancellationToken);
                return;
            }

            attempt = 0;
            await SaveAgentJsonAsync(args, steps, activityId, classification, formId, cancellationToken);
            CopyAgentFields(classification, fields);
            var invoice = IsInvoice(classification);
            ocrText = ReadString(classification, "ocr_text");
            documentType = ReadNested(classification, "classification", "documentType") ?? "UNKNOWN";

            if (!invoice || string.IsNullOrWhiteSpace(ocrText))
            {
                // Not an invoice, or no OCR text: the file goes to FTP Unprocessed.
                pythonFailed = true;
                if (invoice && string.IsNullOrWhiteSpace(ocrText))
                {
                    MjbUsForm.Set(fields, MjbUsForm.ClassificationStatus, MjbUsForm.ClassificationStatusId, MjbUsForm.StatusFailed);
                    MjbUsForm.Set(
                        fields,
                        MjbUsForm.ErrorCode,
                        MjbUsForm.ErrorCodeId,
                        "Classification did not return OCR text.");
                }

                MjbUsForm.Set(fields, MjbUsForm.RequestStatus, MjbUsForm.RequestStatusId, MjbUsForm.RequestForceClose);
                activityId = await MoveByReviewAsync(
                    args, steps, activityId, "Failed", fields, formId, "MJB classification", cancellationToken)
                    ?? activityId;
                stage = MjbUsAgent.Ftp;
            }
            else
            {
                activityId = await MoveByReviewAsync(
                    args, steps, activityId, "SUCCEEDED", fields, formId, "MJB classification", cancellationToken)
                    ?? activityId;
                stage = MjbUsAgent.Ocr;
            }
        }
        else
        {
            var saved = await ReadSavedAgentJsonAsync(args, steps, MjbUsAgent.Classification, cancellationToken);
            if (saved is { } classification)
            {
                CopyAgentFields(classification, fields);
                ocrText = ReadString(classification, "ocr_text");
                documentType = ReadNested(classification, "classification", "documentType") ?? "UNKNOWN";
                pythonFailed = !IsInvoice(classification);
            }
            else
            {
                pythonFailed = true;
            }

            if (stage == MjbUsAgent.Ocr && string.IsNullOrWhiteSpace(ocrText))
                throw new InvalidOperationException("The classification result of this request was not found, so OCR cannot run again.");
        }

        if (stage == MjbUsAgent.Ocr)
        {
            await ReportAsync(hangfireJobId, "PROCESSING", $"{MjbUsAgent.OcrLabel} started", 45, cancellationToken);
            var (result, callError) = await CallAgentAsync(
                chatUrl, BuildOcrBody(args, activityId, ocrText!, documentType), MjbUsAgent.OcrLabel, args, cancellationToken);
            if (callError != null)
            {
                // The call broke: the request stays on OCR, tries again by itself, then waits for Retry.
                await SaveAgentJsonAsync(
                    args, steps, activityId,
                    FailureJson("Extraction Status", MjbUsForm.StatusFailed, callError),
                    formId, cancellationToken);
                await RetryLaterOrStopAsync(
                    args, attempt, hangfireJobId, activityId, MjbUsAgent.OcrLabel, callError,
                    MjbRetry.AgentDelays, cancellationToken);
                return;
            }

            ocr = result;
            await SaveAgentJsonAsync(args, steps, activityId, ocr, formId, cancellationToken);
            CopyAgentFields(ocr, fields);
            if (!IsSucceeded(ocr, "Extraction Status"))
            {
                // OCR ran but extraction failed (often a model or OCR-service hiccup): the request stays on OCR,
                // tries again by itself, then waits for Retry instead of going to FTP Unprocessed.
                var extractionError = ReadString(ocr, "ERROR CODE")
                    ?? ReadString(ocr, "ERROR")
                    ?? "OCR could not extract the invoice.";
                await RetryLaterOrStopAsync(
                    args, attempt, hangfireJobId, activityId, MjbUsAgent.OcrLabel, extractionError,
                    MjbRetry.AgentDelays, cancellationToken);
                return;
            }

            attempt = 0;
            var ocrReview = "SUCCEEDED";

            activityId = await MoveByReviewAsync(
                args, steps, activityId, ocrReview, fields, formId, "MJB OCR", cancellationToken)
                ?? activityId;
        }
        else if (await ReadSavedAgentJsonAsync(args, steps, MjbUsAgent.Ocr, cancellationToken) is { } savedOcr)
        {
            // FTP retry: the OCR result saved earlier.
            ocr = savedOcr;
            CopyAgentFields(ocr, fields);
            if (!IsSucceeded(ocr, "Extraction Status"))
                pythonFailed = true;
        }
        else
        {
            pythonFailed = true;
        }

        await RunFtpAsync(
            args, attempt, hangfireJobId, chatUrl, steps, activityId, formId, fields, ocr, documentType, pythonFailed,
            cancellationToken);
    }

    /// <summary>
    /// A step that broke: queues the next automatic try of the same step, or, when none is left (or waiting cannot
    /// fix it), fails the job. The request then stays on that step and the report offers Retry.
    /// </summary>
    private async Task RetryLaterOrStopAsync(
        MjbUsAgentJobArgs args,
        int attempt,
        string hangfireJobId,
        string activityId,
        string what,
        string error,
        IReadOnlyList<TimeSpan> delays,
        CancellationToken cancellationToken)
    {
        if (MjbRetry.NextDelay(attempt, error, delays) is { } wait)
        {
            var next = attempt + 1;
            var label = $"{what} failed; retry {next} of {delays.Count} in {wait.TotalMinutes:0} min";
            var retryJobId = await _jobs.ScheduleAsync(
                args with { ActivityId = activityId, Attempt = next },
                wait,
                label,
                cancellationToken);
            _logger.LogWarning(
                "MJB {Step} failed for {InstanceId}: {Error}. Retry {Attempt} queued as job {JobId}.",
                what,
                args.InstanceId,
                error,
                next,
                retryJobId);
            await ReportAsync(hangfireJobId, "COMPLETED", label, 100, cancellationToken);
            return;
        }

        // No try left: the request stays on this step and waits for Retry in the Agent Activity report.
        throw new InvalidOperationException(error);
    }

    /// <summary>
    /// Uploads the file over SFTP. Success closes the request (Workflow Success). A failed upload leaves the request
    /// on its FTP step, saves the reason, and tries again by itself after 1, 5 and 15 minutes unless the error cannot
    /// be fixed by waiting. When no try is left, the job fails so the request can be retried from the report.
    /// </summary>
    private async Task RunFtpAsync(
        MjbUsAgentJobArgs args,
        int attempt,
        string hangfireJobId,
        string chatUrl,
        IReadOnlyList<WorkflowStep> steps,
        string activityId,
        string formId,
        Dictionary<string, string> fields,
        JsonElement ocr,
        string documentType,
        bool pythonFailed,
        CancellationToken cancellationToken)
    {
        var started = attempt > 0
            ? $"{MjbUsAgent.FtpLabel} retry {attempt} of {MjbRetry.FtpDelays.Length} started"
            : $"{MjbUsAgent.FtpLabel} started";
        await ReportAsync(hangfireJobId, "PROCESSING", started, 75, cancellationToken);
        // The FTP step's own settings (connection + folder) win; without them, the shared "FTP" connector as before.
        var target = await ReadFtpTargetAsync(args.WorkflowId, activityId, cancellationToken);
        // The file name's time is when the request reached this FTP step, so every try (automatic, Retry, or a
        // restarted job) uses the same name and a second upload replaces the first file instead of adding one.
        var nameTime = await FtpStepStartedAsync(args.InstanceId, steps, activityId, cancellationToken) ?? DateTime.UtcNow;
        var connector = (target?.ConnectorId is { } chosen
                ? await LoadConnectorAsync(chosen, cancellationToken)
                : null)
            ?? await EnsureFtpConnectorAsync(args.UserId, cancellationToken);
        var (ftp, callError) = await CallAgentAsync(
            chatUrl,
            BuildFtpBody(
                args,
                activityId,
                ocr,
                documentType,
                connector,
                target?.RemotePath,
                await ReadRequestNoAsync(args.WorkflowId, args.InstanceId, cancellationToken),
                nameTime),
            MjbUsAgent.FtpLabel,
            args,
            cancellationToken);
        if (callError != null)
            ftp = FailureJson("FTP status", MjbUsForm.FtpQueued, callError);
        await SaveAgentJsonAsync(args, steps, activityId, ftp, formId, cancellationToken);
        CopyAgentFields(ftp, fields);
        var ftpStatus = MapFtpStatus(ReadString(ftp, "FTP status") ?? ReadString(ftp, "FTP Status"));
        MjbUsForm.Set(fields, MjbUsForm.FtpStatus, MjbUsForm.FtpStatusId, ftpStatus);

        if (!string.Equals(ftpStatus, MjbUsForm.FtpSuccess, StringComparison.OrdinalIgnoreCase))
        {
            var error = callError
                ?? ReadString(ftp, "ERROR")
                ?? ReadString(ftp, "ERROR CODE")
                ?? "The file was not uploaded.";
            // The request stays on the FTP step (not Workflow Success): automatic tries, then Retry in the report.
            await RetryLaterOrStopAsync(
                args, attempt, hangfireJobId, activityId, "FTP upload", $"FTP upload failed: {error}",
                MjbRetry.FtpDelays, cancellationToken);
            return;
        }

        if (!pythonFailed)
            MjbUsForm.Set(fields, MjbUsForm.RequestStatus, MjbUsForm.RequestStatusId, MjbUsForm.RequestSuccess);

        await MoveByReviewAsync(args, steps, activityId, "SUCCESS", fields, formId, "MJB FTP", cancellationToken);
        await ReportAsync(hangfireJobId, "COMPLETED", $"{MjbUsAgent.FtpLabel} completed", 100, cancellationToken);
    }

    /// <summary>
    /// Calls one agent. When the call itself breaks (agents service down, time-out, error reply, unreadable body),
    /// returns the reason instead of throwing, so the request still moves on.
    /// </summary>
    private async Task<(JsonElement Result, string? Error)> CallAgentAsync(
        string chatUrl,
        string body,
        string label,
        MjbUsAgentJobArgs args,
        CancellationToken cancellationToken)
    {
        try
        {
            using var doc = await PostJsonAsync(chatUrl, body, cancellationToken);
            return (Unwrap(doc.RootElement).Clone(), null);
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested
            && ex is HttpRequestException or TaskCanceledException or InvalidOperationException or JsonException)
        {
            _logger.LogWarning(ex, "MJB {Agent} call failed for instance {InstanceId}.", label, args.InstanceId);
            var message = ex is TaskCanceledException ? "no answer in time" : ex.Message;
            if (message.Length > 300)
                message = message[..300];
            return (default, $"{label} call failed: {message}");
        }
    }

    /// <summary>What is saved for an agent that could not be reached: its status and the reason.</summary>
    internal static JsonElement FailureJson(string statusName, string status, string error) =>
        JsonSerializer.SerializeToElement(new Dictionary<string, string>
        {
            [statusName] = status,
            ["ERROR"] = error,
            ["ERROR CODE"] = error
        });

    /// <summary>The latest response saved for one earlier step of this request (<paramref name="kind"/>), if any.</summary>
    private async Task<JsonElement?> ReadSavedAgentJsonAsync(
        MjbUsAgentJobArgs args,
        IReadOnlyList<WorkflowStep> steps,
        string kind,
        CancellationToken cancellationToken)
    {
        var step = MjbUsAgent.FindStep(steps, kind);
        if (step == null || string.IsNullOrWhiteSpace(step.StageType))
            return null;
        try
        {
            var connectionString = _connectionProvider.ConnectionString;
            if (string.IsNullOrWhiteSpace(connectionString))
                return null;
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            // The suffix comes from a Guid, so it is only hex characters.
            await using var cmd = new NpgsqlCommand(
                $"""
                SELECT agent_response FROM workflow.agent_data_validation_{args.WorkflowId.ToString("N")[..8]}
                WHERE process_id = @Id AND upper(type) = upper(@Type) AND NOT coalesce(is_deleted, false)
                  AND agent_response IS NOT NULL
                ORDER BY id DESC
                LIMIT 1
                """,
                connection);
            cmd.Parameters.AddWithValue("@Id", args.InstanceId);
            cmd.Parameters.AddWithValue("@Type", step.StageType.Trim());
            if (await cmd.ExecuteScalarAsync(cancellationToken) is not string json || string.IsNullOrWhiteSpace(json))
                return null;
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.Clone();
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException or JsonException)
        {
            _logger.LogWarning(ex, "MJB: saved {Kind} result of {InstanceId} could not be read.", kind, args.InstanceId);
            return null;
        }
    }

    /// <summary>
    /// Uses the node's proceed action. The open step stays in inbox.
    /// Each finished step stays in sent so the stage is still visible after the ticket moves on.
    /// Workflow Success stays in completed.
    /// </summary>
    private async Task<string?> MoveByReviewAsync(
        MjbUsAgentJobArgs args,
        IReadOnlyList<WorkflowStep> steps,
        string activityId,
        string review,
        IReadOnlyDictionary<string, string> fields,
        string formId,
        string comments,
        CancellationToken cancellationToken)
    {
        var current = steps.FirstOrDefault(step => MjbUsAgent.SameActivity(step, activityId))
            ?? throw new InvalidOperationException($"MJB_US activity '{activityId}' was not found.");
        var action = WorkflowStepActionsHelper.ParseActions(current.ActionsJson)
            .FirstOrDefault(item => string.Equals(item.ProceedAction, review, StringComparison.OrdinalIgnoreCase));
        if (action == null || string.IsNullOrWhiteSpace(action.ProceedAction))
            throw new InvalidOperationException($"Node '{current.Name}' has no proceed action '{review}'.");

        var target = steps.FirstOrDefault(step => PointsAt(action.ToBlockId, step));
        var moved = await _mediator.Send(
            new MoveToNextStepCommand(
                args.InstanceId,
                activityId,
                Review: action.ProceedAction,
                Comments: comments,
                ActivityUserId: args.UserId,
                FormId: formId,
                FormDataFields: fields,
                EndWorkflow: false),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "MJB_US move-next failed.");

        _logger.LogInformation(
            "MJB_US move-next from {FromStep} review {Review} opened {NextStep} in {Mailbox}.",
            current.Name,
            action.ProceedAction,
            moved.NextStepName,
            target != null && string.Equals(target.StageType, "END", StringComparison.OrdinalIgnoreCase)
                ? "completed"
                : "inbox");

        if (moved.WorkflowCompleted || target == null)
            return null;

        return MjbUsAgent.ActivityIdOf(target);
    }

    /// <summary>
    /// Stores this agent's JSON on workflow.agent_data_validation_{workflow8}.
    /// type is the step stage (CLASSIFICATION_AGENT, OCR, FTP_AGENT) so mailbox lists can return each one.
    /// </summary>
    private async Task SaveAgentJsonAsync(
        MjbUsAgentJobArgs args,
        IReadOnlyList<WorkflowStep> steps,
        string activityId,
        JsonElement agent,
        string formId,
        CancellationToken cancellationToken)
    {
        if (agent.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return;

        var step = steps.FirstOrDefault(item => MjbUsAgent.SameActivity(item, activityId));
        if (step == null)
            return;

        var json = agent.GetRawText();
        if (string.IsNullOrWhiteSpace(json))
            return;

        await _agentValidation.SaveAgentValidationAsync(
            args.WorkflowId,
            args.InstanceId,
            step,
            args.UserId,
            new MoveToNextStepApAgentPayload(
                TransactionId: null,
                InstanceId: args.InstanceId,
                AiAgentResponseJson: json,
                AiAgentHtml: null,
                RepositoryItemId: null,
                RepositoryId: null,
                FormId: formId,
                FormEntryId: null),
            legacyTransactionId: null,
            cancellationToken);
    }

    private static bool PointsAt(string? blockId, WorkflowStep target)
    {
        if (string.IsNullOrWhiteSpace(blockId))
            return false;

        return string.Equals(blockId.Trim(), MjbUsAgent.ActivityIdOf(target), StringComparison.OrdinalIgnoreCase)
            || string.Equals(blockId.Trim(), target.Id.ToString("D"), StringComparison.OrdinalIgnoreCase)
            || string.Equals(blockId.Trim(), target.Id.ToString("N"), StringComparison.OrdinalIgnoreCase);
    }

    private static Dictionary<string, string> MailFields(MjbUsAgentJobArgs args)
    {
        var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        MjbUsForm.Set(fields, MjbUsForm.EmailSubject, MjbUsForm.EmailSubjectId, args.Subject);
        MjbUsForm.Set(fields, MjbUsForm.FromEmail, MjbUsForm.FromEmailId, args.FromEmail);
        MjbUsForm.Set(fields, MjbUsForm.EmailReceivedAt, MjbUsForm.EmailReceivedAtId, args.ReceivedAt);
        MjbUsForm.Set(fields, MjbUsForm.ReceivedFilename, MjbUsForm.ReceivedFilenameId, args.FileName);
        MjbUsForm.Set(fields, MjbUsForm.MessageId, MjbUsForm.MessageIdId, args.MessageId);
        return fields;
    }

    private static void CopyAgentFields(JsonElement root, IDictionary<string, string> fields)
    {
        MjbUsForm.Set(fields, MjbUsForm.ClassificationStatus, MjbUsForm.ClassificationStatusId, ReadString(root, "Classification Status"));
        MjbUsForm.Set(fields, MjbUsForm.ClassificationCompleted, MjbUsForm.ClassificationCompletedId, ReadString(root, "Classification Completed"));
        MjbUsForm.Set(fields, MjbUsForm.ExtractionStatus, MjbUsForm.ExtractionStatusId, ReadString(root, "Extraction Status"));
        MjbUsForm.Set(fields, MjbUsForm.ExtractionCompleted, MjbUsForm.ExtractionCompletedId, ReadString(root, "Extraction Completed"));
        MjbUsForm.Set(
            fields,
            MjbUsForm.FtpStatus,
            MjbUsForm.FtpStatusId,
            MapFtpStatus(ReadString(root, "FTP status") ?? ReadString(root, "FTP Status")));
        MjbUsForm.Set(
            fields,
            MjbUsForm.ErrorCode,
            MjbUsForm.ErrorCodeId,
            ReadString(root, "ERROR CODE") ?? ReadString(root, "ERROR"));
    }

    private static bool IsInvoice(JsonElement root)
    {
        var status = ReadString(root, "Classification Status");
        var documentType = ReadNested(root, "classification", "documentType");
        if (string.Equals(status, MjbUsForm.StatusFailed, StringComparison.OrdinalIgnoreCase))
            return false;
        return string.Equals(documentType, "INVOICE", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsSucceeded(JsonElement root, string statusName) =>
        string.Equals(ReadString(root, statusName), MjbUsForm.StatusSucceeded, StringComparison.OrdinalIgnoreCase);

    internal static string? MapFtpStatus(string? status)
    {
        if (string.IsNullOrWhiteSpace(status))
            return null;

        var text = status.Trim();
        if (text.Equals("SUCCESS", StringComparison.OrdinalIgnoreCase)
            || text.Equals("SUCCEEDED", StringComparison.OrdinalIgnoreCase)
            || text.Equals(MjbUsForm.FtpSuccess, StringComparison.OrdinalIgnoreCase))
            return MjbUsForm.FtpSuccess;

        return MjbUsForm.FtpQueued;
    }

    private string BuildClassificationBody(MjbUsAgentJobArgs args, string activityId)
    {
        var payload = TrackingPayload(args, activityId);
        payload["agent"] = "CLASSIFICATION";
        payload["blobPath"] = args.BlobPath;
        // No model here: the agents service uses its configured classification model.
        payload["pageno"] = "-1";
        return Wrap("classification", $"cls-{args.InstanceId:N}", payload);
    }

    private string BuildOcrBody(MjbUsAgentJobArgs args, string activityId, string ocrText, string documentType)
    {
        var payload = TrackingPayload(args, activityId);
        payload["agent"] = "OCR";
        payload["ocr_text"] = ocrText;
        payload["blobPath"] = args.BlobPath;
        // No model here: the agents service uses its configured OCR model.
        payload["documentType"] = documentType;
        return Wrap("ramco_ocr", $"ocr-{args.InstanceId:N}", payload);
    }

    private string BuildFtpBody(
        MjbUsAgentJobArgs args,
        string activityId,
        JsonElement ocr,
        string documentType,
        FtpConnector connector,
        string? remotePath,
        string? requestNo,
        DateTime nameTime)
    {
        var payload = TrackingPayload(args, activityId);
        payload["agent"] = "FTP";
        if (!string.IsNullOrWhiteSpace(remotePath))
        {
            // The step is the folder: FTP Processed and FTP Unprocessed each send to the folder set on them.
            payload["sftpProcessedDir"] = remotePath;
            payload["sftpUnprocessedDir"] = remotePath;
        }
        payload["blobPath"] = args.BlobPath;
        payload["model"] = FtpModel;
        payload["documentType"] = documentType;
        payload["connectorName"] = connector.Name;
        payload["connectorId"] = connector.Id.ToString("D");
        payload["connector"] = new Dictionary<string, object?>
        {
            ["id"] = connector.Id.ToString("D"),
            ["name"] = connector.Name,
            ["providerCode"] = connector.ProviderCode,
            // The agent loads the SFTP login itself from connector_id; the secrets are not sent along.
            ["configJson"] = ConnectorConfigSecrets.MaskForResponse(connector.ConfigJson, connector.ProviderCode)
        };
        payload["ocr_json"] = BuildOcrJson(ocr);
        payload["remarks"] = new Dictionary<string, object?>
        {
            // The agent names both uploaded files after this: 20261124_071602_REQ-53.pdf / .json (UTC time of the upload).
            ["unique ref no"] = UploadFileName(
                nameTime,
                !string.IsNullOrWhiteSpace(requestNo)
                    ? requestNo
                    : string.IsNullOrWhiteSpace(args.MessageId) ? args.InstanceId.ToString("N") : args.MessageId),
            ["Request No"] = requestNo,
            ["Message ID"] = args.MessageId,
            ["From"] = args.FromEmail,
            ["Email_Subject"] = args.Subject,
            ["Received Filename"] = args.FileName
        };
        return Wrap("ftp", $"ftp-{args.InstanceId:N}", payload);
    }

    /// <summary>When the request reached the FTP step <paramref name="activityId"/> (UTC), or null when unknown.</summary>
    private async Task<DateTime?> FtpStepStartedAsync(
        Guid instanceId,
        IReadOnlyList<WorkflowStep> steps,
        string activityId,
        CancellationToken cancellationToken)
    {
        var step = steps.FirstOrDefault(item => MjbUsAgent.SameActivity(item, activityId));
        if (step == null || await _repository.GetInstanceByIdAsync(instanceId, cancellationToken) is not { } instance)
            return null;
        var stepInstance = WorkflowStepTransitionHelper.FindStepInstance(instance, step.Id);
        var at = stepInstance?.StartedAtUtc ?? stepInstance?.CreatedAtUtc;
        return at is { } value && value != default ? DateTime.SpecifyKind(value, DateTimeKind.Utc) : null;
    }

    /// <summary>Name of the uploaded PDF and JSON without extension: <c>yyyyMMdd_HHmmss_{reference}</c>, UTC.</summary>
    internal static string UploadFileName(DateTime utcNow, string reference) =>
        $"{utcNow.ToString("yyyyMMdd_HHmmss", System.Globalization.CultureInfo.InvariantCulture)}_{reference.Trim()}";

    private static Dictionary<string, object?> TrackingPayload(MjbUsAgentJobArgs args, string activityId) =>
        new()
        {
            ["envType"] = EnvType,
            ["tenantId"] = args.TenantId.ToString("D"),
            ["workflowId"] = args.WorkflowId.ToString("D"),
            ["repositoryId"] = args.RepositoryId,
            ["instanceId"] = args.InstanceId.ToString("D"),
            ["activityId"] = activityId
        };

    private static string Wrap(string intent, string sessionId, Dictionary<string, object?> payload) =>
        JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["session_id"] = sessionId,
            ["intent"] = intent,
            ["payload"] = payload
        }, JsonOptions);

    internal static Dictionary<string, object?> BuildOcrJson(JsonElement ocr)
    {
        if (!TryGet(ocr, "extraction", out var extraction))
            return new Dictionary<string, object?>();

        JsonElement? header = TryGet(extraction, "invoiceHeader", out var headerElement) ? headerElement.Clone() : null;
        JsonElement? lines = TryGet(extraction, "lineItems", out var lineElement) ? lineElement.Clone() : null;
        return new Dictionary<string, object?>
        {
            ["invoice_header"] = header,
            ["line_items"] = lines
        };
    }

    /// <summary>The connection and folder saved on this FTP step in the workflow builder, if any.</summary>
    private async Task<WorkflowFtpJson.FtpTarget?> ReadFtpTargetAsync(
        Guid workflowId,
        string activityId,
        CancellationToken cancellationToken)
    {
        try
        {
            var json = await _workflowJson.GetWorkflowJsonAsync(workflowId, cancellationToken);
            return WorkflowFtpJson.TryRead(json, activityId);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "MJB FTP: could not read the FTP step settings of workflow {WorkflowId}.", workflowId);
            return null;
        }
    }

    /// <summary>The request number (e.g. REQ-53) of the ticket; null when it cannot be read.</summary>
    private async Task<string?> ReadRequestNoAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken)
    {
        try
        {
            var connectionString = _connectionProvider.ConnectionString;
            if (string.IsNullOrWhiteSpace(connectionString))
                return null;
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            // The suffix comes from a Guid, so it is only hex characters.
            await using var cmd = new NpgsqlCommand(
                $"SELECT reference_number FROM workflow.workflow_instances_{workflowId.ToString("N")[..8]} WHERE id = @Id",
                connection);
            cmd.Parameters.AddWithValue("@Id", instanceId);
            var value = await cmd.ExecuteScalarAsync(cancellationToken) as string;
            return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            _logger.LogWarning(ex, "MJB FTP: request number of {InstanceId} could not be read.", instanceId);
            return null;
        }
    }

    /// <summary>The connector chosen on the FTP step; null (with a warning) when it no longer exists.</summary>
    private async Task<FtpConnector?> LoadConnectorAsync(Guid connectorId, CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        const string sql = """
            SELECT "Id", "Name", "ProviderCode", "ConfigJson"
            FROM dbo."connector"
            WHERE "Id" = @Id AND "IsDeleted" = false
            LIMIT 1;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", connectorId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (await reader.ReadAsync(cancellationToken))
        {
            return new FtpConnector(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3));
        }

        _logger.LogWarning("MJB FTP: connector {ConnectorId} set on the FTP step was not found; using the FTP connector.", connectorId);
        return null;
    }

    private async Task<FtpConnector> EnsureFtpConnectorAsync(Guid userId, CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        const string findSql = """
            SELECT "Id", "Name", "ProviderCode", "ConfigJson"
            FROM dbo."connector"
            WHERE "IsDeleted" = false
              AND LOWER(BTRIM("Name")) = 'ftp'
            LIMIT 1;
            """;
        await using (var find = new NpgsqlCommand(findSql, connection))
        {
            await using var reader = await find.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                return new FtpConnector(
                    reader.GetGuid(0),
                    reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3));
            }
        }

        var id = Guid.NewGuid();
        var createdBy = userId == Guid.Empty ? EmailIngestActorResolver.SystemUserId : userId;
        const string config = """{"host":"","port":22,"username":"","password":"","remotePath":"/","note":"Placeholder FTP connector created for MJB_US. Replace with the live FTP settings."}""";
        const string insertSql = """
            INSERT INTO dbo."connector"
                ("Id", "Name", "ProviderCode", "ConfigJson", "OAuthStatus", "IsDefault", "CreatedAtUtc", "CreatedBy", "IsDeleted")
            VALUES
                (@Id, @Name, 'FTP', @ConfigJson, 'Pending', false, now(), @CreatedBy, false);
            """;
        await using var insert = new NpgsqlCommand(insertSql, connection);
        insert.Parameters.AddWithValue("@Id", id);
        insert.Parameters.AddWithValue("@Name", ConnectorName);
        insert.Parameters.AddWithValue("@ConfigJson", config);
        insert.Parameters.AddWithValue("@CreatedBy", createdBy);
        await insert.ExecuteNonQueryAsync(cancellationToken);
        _logger.LogInformation("Inserted placeholder FTP connector {ConnectorId} for MJB_US.", id);
        return new FtpConnector(id, ConnectorName, "FTP", config);
    }

    private async Task<JsonDocument> PostJsonAsync(string chatUrl, string body, CancellationToken cancellationToken)
    {
        var client = _httpClientFactory.CreateClient(nameof(MjbUsAgentPipelineService));
        using var content = new StringContent(body, Encoding.UTF8, "application/json");
        using var response = await client.PostAsync(chatUrl, content, cancellationToken);
        var responseText = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            var detail = responseText.Length > 500 ? responseText[..500] : responseText;
            throw new InvalidOperationException($"MJB agent chat returned {(int)response.StatusCode}: {detail}");
        }

        if (string.IsNullOrWhiteSpace(responseText))
            throw new InvalidOperationException("MJB agent chat returned an empty body.");

        return JsonDocument.Parse(responseText);
    }

    private async Task ReportAsync(
        string jobId,
        string stage,
        string message,
        int percent,
        CancellationToken cancellationToken)
    {
        await _progress.UpdateProgressAsync(
            jobId,
            new ApAgentJobProgressUpdate(stage, message, percent),
            cancellationToken);
    }

    internal static JsonElement Unwrap(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
            return root;

        if (HasFormStatus(root))
            return root;

        JsonElement? fallback = null;
        foreach (var name in new[]
        {
            "classification_result", "ramco_ocr_result", "ftp_result",
            "payload", "result", "data", "output"
        })
        {
            if (!TryGet(root, name, out var child) || child.ValueKind != JsonValueKind.Object)
                continue;

            if (HasFormStatus(child))
                return child;

            fallback ??= child;
        }

        return fallback ?? root;
    }

    private static bool HasFormStatus(JsonElement element) =>
        HasAny(element, "Classification Status", "Extraction Status", "FTP status", "FTP Status");

    private static bool HasAny(JsonElement element, params string[] names) =>
        names.Any(name => TryGet(element, name, out _));

    internal static string? ReadNested(JsonElement element, string objectName, string propertyName)
    {
        if (!TryGet(element, objectName, out var child))
            return null;
        return ReadString(child, propertyName);
    }

    internal static string? ReadString(JsonElement element, string name)
    {
        if (!TryGet(element, name, out var value) || value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            return null;

        return value.ValueKind switch
        {
            JsonValueKind.String => value.GetString(),
            JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False => value.GetRawText(),
            _ => null
        };
    }

    internal static bool TryGet(JsonElement element, string name, out JsonElement value)
    {
        value = default;
        if (element.ValueKind != JsonValueKind.Object)
            return false;

        foreach (var property in element.EnumerateObject())
        {
            if (!string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase))
                continue;

            value = property.Value;
            return true;
        }

        return false;
    }

    private sealed record FtpConnector(Guid Id, string Name, string? ProviderCode, string? ConfigJson);
}
