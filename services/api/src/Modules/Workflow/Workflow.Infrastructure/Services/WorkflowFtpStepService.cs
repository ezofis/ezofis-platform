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

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// The FTP step (stage type <c>FTP_AGENT</c>) of any workflow except MJB_US, which runs its own pipeline. When a ticket arrives on
/// the step, this sends the ticket's file and the extracted data to the agents' FTP agent over the connection and folder set on
/// the step, the same request MJB_US sends. The answer is saved (FTP Status and ERROR CODE on the form). A good upload moves the
/// ticket on; a failed one keeps it on the step and tries again after 1, 5 and 15 minutes.
/// <para>
/// The data comes from the ticket's earlier Agent steps: the newest answer with a <c>classification</c> object gives the
/// document type and the newest with an <c>extraction</c> object (invoiceHeader, lineItems) gives the data. The remarks
/// come from the form's email fields (Email Subject, From Email, Message ID, Received Filename).
/// </para>
/// </summary>
public sealed class WorkflowFtpStepService : IWorkflowFtpStepService
{
    private const string EnvType = "live";
    private const string FtpModel = "OpenAI GPT-4.1";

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
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IDynamicTableRepository _attachments;
    private readonly IWorkflowFtpStepJobClient _jobs;
    private readonly AgentsChatOptions _agentsChat;
    private readonly ILogger<WorkflowFtpStepService> _logger;
    private readonly IAgentStepService? _agentSteps;
    private readonly IAgentStepEnvironment? _agentEnv;

    public WorkflowFtpStepService(
        IHttpClientFactory httpClientFactory,
        IWorkflowRepository repository,
        ITenantConnectionProvider connectionProvider,
        IMediator mediator,
        IApAgentJobProgressService progress,
        IWorkflowApAgentMoveNextService agentValidation,
        IWorkflowJsonStorageService workflowJson,
        IDynamicTableRepository attachments,
        IWorkflowFtpStepJobClient jobs,
        IOptions<AgentsChatOptions> agentsChat,
        ILogger<WorkflowFtpStepService> logger,
        IAgentStepService? agentSteps = null,
        IAgentStepEnvironment? agentEnv = null)
    {
        _httpClientFactory = httpClientFactory;
        _repository = repository;
        _connectionProvider = connectionProvider;
        _mediator = mediator;
        _progress = progress;
        _agentValidation = agentValidation;
        _workflowJson = workflowJson;
        _attachments = attachments;
        _jobs = jobs;
        _agentsChat = agentsChat.Value;
        _logger = logger;
        _agentSteps = agentSteps;
        _agentEnv = agentEnv;
    }

    public async Task ExecuteAsync(WorkflowFtpStepJobArgs args, string hangfireJobId, CancellationToken cancellationToken = default)
    {
        if (MjbUsAgent.IsThisWorkflow(args.WorkflowId, args.TenantId))
            return;

        var workflow = await _repository.GetByIdWithStepsAsync(args.WorkflowId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow not found.");
        var steps = workflow.Steps.OrderBy(step => step.Order).ToList();
        var step = steps.FirstOrDefault(item => SameActivity(item, args.ActivityId));
        if (!WorkflowFtpStep.IsFtpStep(step))
            return;

        // A retry that comes after the ticket was moved by hand (or by an earlier try) does nothing.
        if (await _repository.GetInstanceByIdAsync(args.InstanceId, cancellationToken) is not { } instance)
            return;
        var stepInstance = WorkflowStepTransitionHelper.FindStepInstance(instance, step!.Id);
        if (stepInstance == null || instance.CurrentStepInstanceId != stepInstance.Id)
        {
            _logger.LogInformation("FTP step {ActivityId}: ticket {InstanceId} is no longer on the step; nothing to upload.", args.ActivityId, args.InstanceId);
            return;
        }

        var chatUrl = _agentsChat.ResolveChatUrl();
        if (string.IsNullOrWhiteSpace(chatUrl))
            throw new InvalidOperationException("Agents:ChatUrl is not configured.");

        await ReportAsync(
            hangfireJobId,
            args.Attempt > 0 ? $"{WorkflowFtpStep.StatusLabel} retry {args.Attempt} of {MjbRetry.FtpDelays.Length} started" : $"{WorkflowFtpStep.StatusLabel} started",
            cancellationToken);

        var workflowJson = await _workflowJson.GetWorkflowJsonAsync(args.WorkflowId, cancellationToken);
        var target = WorkflowFtpJson.TryRead(workflowJson, ActivityIdOf(step));
        if (target?.ConnectorId is not { } connectorId)
            throw new InvalidOperationException($"No FTP connection is set on the step '{step.Name}'.");
        var connector = await LoadConnectorAsync(connectorId, cancellationToken)
            ?? throw new InvalidOperationException($"The FTP connection set on the step '{step.Name}' was not found.");

        var formId = string.IsNullOrWhiteSpace(args.FormId) ? workflow.FormId : args.FormId;
        var form = await LoadFormAsync(args, formId, cancellationToken);
        var (classification, extraction) = await LatestAgentAnswersAsync(args, cancellationToken);
        if (classification == null || extraction == null)
        {
            var (promptClassification, promptExtraction) = await LatestPromptAgentAnswersAsync(args, cancellationToken);
            classification ??= promptClassification;
            extraction ??= promptExtraction;
        }
        var blobPath = await LatestFilePathAsync(args, cancellationToken);
        var requestNo = await ReadRequestNoAsync(args.WorkflowId, args.InstanceId, cancellationToken);
        var startedAt = stepInstance.StartedAtUtc ?? stepInstance.CreatedAtUtc;
        var nameTime = startedAt != default ? DateTime.SpecifyKind(startedAt, DateTimeKind.Utc) : DateTime.UtcNow;

        var body = BuildFtpBody(
            args,
            ActivityIdOf(step),
            workflow.RepositoryId,
            blobPath,
            extraction,
            classification is { } c ? MjbUsAgentPipelineService.ReadNested(c, "classification", "documentType") : null,
            connector,
            target.RemotePath,
            requestNo,
            nameTime,
            form);

        var (ftp, callError) = await CallAgentAsync(chatUrl, body, args, cancellationToken);
        if (callError != null)
            ftp = MjbUsAgentPipelineService.FailureJson("FTP status", MjbUsForm.FtpQueued, callError);
        await SaveAnswerAsync(args, step, ftp, formId, cancellationToken);

        var ftpStatus = MjbUsAgentPipelineService.MapFtpStatus(
            MjbUsAgentPipelineService.ReadString(ftp, "FTP status") ?? MjbUsAgentPipelineService.ReadString(ftp, "FTP Status"));
        var errorCode = MjbUsAgentPipelineService.ReadString(ftp, "ERROR CODE") ?? MjbUsAgentPipelineService.ReadString(ftp, "ERROR");
        var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        Set(fields, MjbUsForm.FtpStatus, ftpStatus ?? MjbUsForm.FtpQueued);
        Set(fields, MjbUsForm.ErrorCode, errorCode);

        if (!string.Equals(ftpStatus, MjbUsForm.FtpSuccess, StringComparison.OrdinalIgnoreCase))
        {
            var error = callError ?? errorCode ?? "The file was not uploaded.";
            if (MjbRetry.NextDelay(args.Attempt, error, MjbRetry.FtpDelays) is { } wait)
            {
                var next = args.Attempt + 1;
                var label = $"{WorkflowFtpStep.StatusLabel} failed; retry {next} of {MjbRetry.FtpDelays.Length} in {wait.TotalMinutes:0} min";
                var retryJobId = await _jobs.ScheduleAsync(args with { Attempt = next }, wait, label, cancellationToken);
                _logger.LogWarning(
                    "FTP step {ActivityId} failed for {InstanceId}: {Error}. Retry {Attempt} queued as job {JobId}.",
                    args.ActivityId, args.InstanceId, error, next, retryJobId);
                return;
            }

            // No try left (or waiting cannot fix it): the ticket stays on the FTP step and the job shows why.
            throw new InvalidOperationException($"FTP upload failed: {error}");
        }

        // Uploaded after a successful extraction: the request is done (the same "Request Status" MJB_US sets).
        if (extraction is { } done
            && string.Equals(MjbUsAgentPipelineService.ReadString(done, "Extraction Status"), MjbUsForm.StatusSucceeded, StringComparison.OrdinalIgnoreCase))
            Set(fields, MjbUsForm.RequestStatus, MjbUsForm.RequestSuccess);

        var action = WorkflowStepActionsHelper.ParseActions(step.ActionsJson)
            .Where(item => !string.IsNullOrWhiteSpace(item.ProceedAction))
            .OrderByDescending(item => string.Equals(item.ProceedAction, "SUCCESS", StringComparison.OrdinalIgnoreCase))
            .FirstOrDefault()
            ?? throw new InvalidOperationException($"The step '{step.Name}' has no action to move the ticket on.");
        var moved = await _mediator.Send(
            new MoveToNextStepCommand(
                args.InstanceId,
                ActivityIdOf(step),
                Review: action.ProceedAction,
                Comments: "FTP upload",
                ActivityUserId: args.UserId,
                FormId: formId,
                FormDataFields: fields,
                EndWorkflow: false),
            cancellationToken);
        if (!moved.Success)
            throw new InvalidOperationException(moved.Message ?? "Move-next after the FTP upload failed.");

        _logger.LogInformation(
            "FTP step {Step} uploaded the file of {InstanceId} and moved it to {NextStep}.",
            step.Name, args.InstanceId, moved.NextStepName);
    }

    internal string BuildFtpBody(
        WorkflowFtpStepJobArgs args,
        string activityId,
        string? repositoryId,
        string? blobPath,
        JsonElement? extraction,
        string? documentType,
        FtpConnector connector,
        string? remotePath,
        string? requestNo,
        DateTime nameTime,
        IReadOnlyDictionary<string, string> form)
    {
        var messageId = Field(form, MjbUsForm.MessageId);
        var payload = new Dictionary<string, object?>
        {
            ["envType"] = EnvType,
            ["tenantId"] = args.TenantId.ToString("D"),
            ["workflowId"] = args.WorkflowId.ToString("D"),
            ["repositoryId"] = repositoryId,
            ["instanceId"] = args.InstanceId.ToString("D"),
            ["activityId"] = activityId,
            ["agent"] = "FTP"
        };
        if (!string.IsNullOrWhiteSpace(remotePath))
        {
            // The step is the folder: FTP Processed and FTP Unprocessed each send to the folder set on them.
            payload["sftpProcessedDir"] = remotePath;
            payload["sftpUnprocessedDir"] = remotePath;
        }
        payload["blobPath"] = blobPath;
        payload["model"] = FtpModel;
        payload["documentType"] = documentType ?? string.Empty;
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
        payload["ocr_json"] = extraction is { } ocr
            ? MjbUsAgentPipelineService.BuildOcrJson(ocr)
            : new Dictionary<string, object?>();
        payload["remarks"] = new Dictionary<string, object?>
        {
            ["unique ref no"] = MjbUsAgentPipelineService.UploadFileName(
                nameTime,
                !string.IsNullOrWhiteSpace(requestNo)
                    ? requestNo
                    : string.IsNullOrWhiteSpace(messageId) ? args.InstanceId.ToString("N") : messageId),
            ["Request No"] = requestNo,
            ["Message ID"] = messageId,
            ["From"] = Field(form, MjbUsForm.FromEmail, "From"),
            ["Email_Subject"] = Field(form, MjbUsForm.EmailSubject),
            ["Received Filename"] = Field(form, MjbUsForm.ReceivedFilename, "Received Filename")
        };
        return JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["session_id"] = $"ftp-{args.InstanceId:N}",
            ["intent"] = "ftp",
            ["payload"] = payload
        }, JsonOptions);
    }

    /// <summary>
    /// A published Agent Builder agent (e.g. ap-invoice) answers with <c>doc_type</c> instead of a
    /// <c>classification</c> object. Returns <c>{ "classification": { "documentType": … } }</c>, or null.
    /// </summary>
    internal static JsonElement? PublishedClassification(JsonElement output)
    {
        var docType = MjbUsAgentPipelineService.ReadString(output, "doc_type");
        if (string.IsNullOrWhiteSpace(docType))
            return null;
        return JsonSerializer.SerializeToElement(new Dictionary<string, object?>
        {
            ["classification"] = new Dictionary<string, object?> { ["documentType"] = docType.Trim() }
        });
    }

    /// <summary>
    /// A published Agent Builder agent (e.g. ap-invoice) answers with <c>ap_extracted</c>
    /// (<c>invoice_header</c>, <c>Line Item</c>) instead of an <c>extraction</c> object. Returns
    /// <c>{ "extraction": { "invoiceHeader": …, "lineItems": … } }</c>, or null. No "Extraction Status" is
    /// set, so the request's status is left as it is.
    /// </summary>
    internal static JsonElement? PublishedExtraction(JsonElement output)
    {
        if (!MjbUsAgentPipelineService.TryGet(output, "ap_extracted", out var extracted)
            || extracted.ValueKind != JsonValueKind.Object)
            return null;
        JsonElement? header = MjbUsAgentPipelineService.TryGet(extracted, "invoice_header", out var h)
            && h.ValueKind == JsonValueKind.Object ? h.Clone() : null;
        JsonElement? lines = MjbUsAgentPipelineService.TryGet(extracted, "Line Item", out var l)
            && l.ValueKind == JsonValueKind.Array ? l.Clone() : null;
        if (header == null && lines == null)
            return null;
        return JsonSerializer.SerializeToElement(new Dictionary<string, object?>
        {
            ["extraction"] = new Dictionary<string, object?>
            {
                ["invoiceHeader"] = header,
                ["lineItems"] = lines
            }
        });
    }

    /// <summary>
    /// The newest Agent-step answers of this ticket that hold a <c>classification</c> and an <c>extraction</c> object;
    /// when none does, the newest published-agent answer that holds <c>doc_type</c> / <c>ap_extracted</c>.
    /// </summary>
    private async Task<(JsonElement? Classification, JsonElement? Extraction)> LatestAgentAnswersAsync(
        WorkflowFtpStepJobArgs args,
        CancellationToken cancellationToken)
    {
        if (_agentSteps == null)
            return (null, null);
        try
        {
            var outputs = (await _agentSteps.ListInstanceRunsAsync(args.WorkflowId, args.InstanceId, null, cancellationToken))
                .OrderByDescending(run => run.CreatedAt)
                .Select(run => run.Run.Output)
                .Where(output => output is { ValueKind: JsonValueKind.Object })
                .Select(output => output!.Value)
                .ToList();
            JsonElement? Find(string name) =>
                outputs.Where(o => MjbUsAgentPipelineService.TryGet(o, name, out var v) && v.ValueKind == JsonValueKind.Object)
                    .Select(o => (JsonElement?)o)
                    .FirstOrDefault();
            return (
                Find("classification") ?? outputs.Select(PublishedClassification).FirstOrDefault(o => o != null),
                Find("extraction") ?? outputs.Select(PublishedExtraction).FirstOrDefault(o => o != null));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "FTP step: the agent answers of {InstanceId} could not be read.", args.InstanceId);
            return (null, null);
        }
    }

    /// <summary>
    /// The newest Prompt agent and Classification step answers of this ticket (agent data validation rows of type
    /// <c>PROMPT_AGENT</c> / <c>DOCUMENT_CLASSIFICATION</c>), which those steps save in the same <c>classification</c> / <c>extraction</c> shape.
    /// </summary>
    private async Task<(JsonElement? Classification, JsonElement? Extraction)> LatestPromptAgentAnswersAsync(
        WorkflowFtpStepJobArgs args,
        CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return (null, null);
        try
        {
            var table = $"workflow.agent_data_validation_{args.WorkflowId.ToString("N")[..8]}";
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            await using var exists = new NpgsqlCommand("SELECT to_regclass(@Table) IS NOT NULL", connection);
            exists.Parameters.AddWithValue("@Table", table);
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return (null, null);

            await using var command = new NpgsqlCommand(
                $"SELECT agent_response FROM {table} WHERE process_id = @InstanceId AND type = ANY(@Types) AND is_deleted = false ORDER BY created_at DESC",
                connection);
            command.Parameters.AddWithValue("@InstanceId", args.InstanceId);
            command.Parameters.AddWithValue("@Types", new[] { WorkflowPromptAgentStep.StageType, WorkflowClassificationStep.StageType });
            JsonElement? classification = null;
            JsonElement? extraction = null;
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken) && (classification == null || extraction == null))
            {
                if (reader.IsDBNull(0))
                    continue;
                using var doc = JsonDocument.Parse(reader.GetString(0));
                var root = doc.RootElement;
                if (classification == null && MjbUsAgentPipelineService.TryGet(root, "classification", out var c) && c.ValueKind == JsonValueKind.Object)
                    classification = root.Clone();
                if (extraction == null && MjbUsAgentPipelineService.TryGet(root, "extraction", out var e) && e.ValueKind == JsonValueKind.Object)
                    extraction = root.Clone();
            }

            return (classification, extraction);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "FTP step: the Prompt agent answers of {InstanceId} could not be read.", args.InstanceId);
            return (null, null);
        }
    }

    /// <summary>The form values of the ticket by label (the email fields the remarks use).</summary>
    private async Task<IReadOnlyDictionary<string, string>> LoadFormAsync(
        WorkflowFtpStepJobArgs args,
        string? formId,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (_agentEnv == null)
            return result;
        try
        {
            var ctx = await _agentEnv.LoadAsync(args.WorkflowId, args.InstanceId, args.ActivityId, formId, cancellationToken);
            if (ctx == null)
                return result;
            foreach (var answer in await _agentEnv.LoadFormAnswersAsync(ctx, args.WorkflowId, cancellationToken))
                result.TryAdd(answer.Label.Trim(), answer.Value);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "FTP step: the form values of {InstanceId} could not be read.", args.InstanceId);
        }

        return result;
    }

    /// <summary>The blob path of the ticket's newest file (the mail's attachment).</summary>
    private async Task<string?> LatestFilePathAsync(WorkflowFtpStepJobArgs args, CancellationToken cancellationToken)
    {
        var rows = await _attachments.GetAttachmentsAsync(args.WorkflowId, args.InstanceId, cancellationToken);
        return rows
            .Where(row => !string.IsNullOrWhiteSpace(row.FilePath))
            .OrderByDescending(row => row.CreatedAtUtc)
            .Select(row => row.FilePath)
            .FirstOrDefault();
    }

    private async Task SaveAnswerAsync(
        WorkflowFtpStepJobArgs args,
        WorkflowStep step,
        JsonElement answer,
        string? formId,
        CancellationToken cancellationToken)
    {
        if (answer.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return;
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
                    FormId: formId,
                    FormEntryId: null),
                legacyTransactionId: null,
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "FTP step: the answer for {InstanceId} could not be saved.", args.InstanceId);
        }
    }

    private async Task<(JsonElement Result, string? Error)> CallAgentAsync(
        string chatUrl,
        string body,
        WorkflowFtpStepJobArgs args,
        CancellationToken cancellationToken)
    {
        try
        {
            var client = _httpClientFactory.CreateClient(nameof(WorkflowFtpStepService));
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var response = await client.PostAsync(chatUrl, content, cancellationToken);
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"agents returned {(int)response.StatusCode}: {(text.Length > 300 ? text[..300] : text)}");
            if (string.IsNullOrWhiteSpace(text))
                throw new InvalidOperationException("agents returned an empty body.");
            using var doc = JsonDocument.Parse(text);
            return (MjbUsAgentPipelineService.Unwrap(doc.RootElement).Clone(), null);
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested
            && ex is HttpRequestException or TaskCanceledException or InvalidOperationException or JsonException)
        {
            _logger.LogWarning(ex, "FTP step call failed for instance {InstanceId}.", args.InstanceId);
            var message = ex is TaskCanceledException ? "no answer in time" : ex.Message;
            if (message.Length > 300)
                message = message[..300];
            return (default, $"{WorkflowFtpStep.StatusLabel} call failed: {message}");
        }
    }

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
            _logger.LogWarning(ex, "FTP step: request number of {InstanceId} could not be read.", instanceId);
            return null;
        }
    }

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
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new FtpConnector(
            reader.GetGuid(0),
            reader.GetString(1),
            reader.IsDBNull(2) ? null : reader.GetString(2),
            reader.IsDBNull(3) ? null : reader.GetString(3));
    }

    private async Task ReportAsync(string jobId, string message, CancellationToken cancellationToken)
    {
        try
        {
            await _progress.UpdateProgressAsync(jobId, new ApAgentJobProgressUpdate("PROCESSING", message, 50), cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "FTP step progress could not be written for job {JobId}.", jobId);
        }
    }

    private static void Set(IDictionary<string, string> fields, string label, string? value)
    {
        if (!string.IsNullOrWhiteSpace(value))
            fields[label] = value.Trim();
    }

    /// <summary>The first non-empty form value among <paramref name="labels"/>.</summary>
    internal static string? Field(IReadOnlyDictionary<string, string> form, params string[] labels) =>
        labels.Select(label => form.TryGetValue(label, out var value) ? value : null)
            .FirstOrDefault(value => !string.IsNullOrWhiteSpace(value));

    private static string ActivityIdOf(WorkflowStep step) => AgentStepDetector.ActivityIdOf(step);

    private static bool SameActivity(WorkflowStep step, string activityId) =>
        string.Equals(ActivityIdOf(step), activityId?.Trim(), StringComparison.OrdinalIgnoreCase)
        || string.Equals(step.Id.ToString("D"), activityId?.Trim(), StringComparison.OrdinalIgnoreCase);

    internal sealed record FtpConnector(Guid Id, string Name, string? ProviderCode, string? ConfigJson);
}
