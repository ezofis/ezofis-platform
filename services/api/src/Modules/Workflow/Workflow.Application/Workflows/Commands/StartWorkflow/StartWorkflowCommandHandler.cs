using SaaSApp.Workflow.Application.Forms;
using System.Text.Json;
using MediatR;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow;

public sealed class StartWorkflowCommandHandler : IRequestHandler<StartWorkflowCommand, StartWorkflowCommandResult>
{
    private readonly IWorkflowRepository _repository;
    private readonly IUnitOfWork _unitOfWork;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUserProvider _currentUserProvider;
    private readonly IWorkflowTableCreator _tableCreator;
    private readonly IWorkflowStartBootstrapService _startBootstrap;
    private readonly IWorkflowTicketNumberService _ticketNumbers;
    private readonly IApAgentPythonJobClient _apAgentPythonJobClient;
    private readonly IFtlAgentJobClient _ftlAgentJobClient;
    private readonly IAgentJobClient? _agentJobClient;
    private readonly IWorkflowFtpStepJobClient? _ftpStepJobClient;
    private readonly IWorkflowPromptAgentStepJobClient? _promptAgentJobClient;
    private readonly IWorkflowClassificationStepJobClient? _classificationJobClient;
    private readonly SaaSApp.SharedKernel.Billing.ICreditGate? _creditGate;
    private readonly IApAgentPythonPipelineService _apAgentPythonPipeline;
    private readonly IApAgentJobProgressService _apAgentJobProgress;
    private readonly IWorkflowSecurityService _security;
    private readonly IMjbUsMailWorkflowStarter _mjbMailStarter;
    private readonly IEmlAttachmentExtractionService _emlAttachmentExtraction;
    private readonly IWorkflowInsightQueue _insightQueue;
    private readonly IWorkflowConditionRouter _conditionRouter;
    private readonly IWorkflowConnectorRunner _connectorRunner;
    private readonly IWorkflowDynamicAssigneeService _dynamicAssignees;
    private readonly IWorkflowJsonStorageService? _workflowJson;
    private readonly IWorkflowInstanceFormStore? _instanceForms;
    private readonly IFormJsonStorageService? _formJsons;
    private readonly IWorkflowRequestRenumberService? _renumber;
    private readonly ILogger<StartWorkflowCommandHandler> _logger;

    public StartWorkflowCommandHandler(
        IWorkflowRepository repository,
        IUnitOfWork unitOfWork,
        ITenantContext tenantContext,
        ICurrentUserProvider currentUserProvider,
        IWorkflowTableCreator tableCreator,
        IWorkflowStartBootstrapService startBootstrap,
        IWorkflowTicketNumberService ticketNumbers,
        IApAgentPythonJobClient apAgentPythonJobClient,
        IFtlAgentJobClient ftlAgentJobClient,
        IApAgentPythonPipelineService apAgentPythonPipeline,
        IApAgentJobProgressService apAgentJobProgress,
        IWorkflowSecurityService security,
        IMjbUsMailWorkflowStarter mjbMailStarter,
        IEmlAttachmentExtractionService emlAttachmentExtraction,
        IWorkflowInsightQueue insightQueue,
        IWorkflowConditionRouter conditionRouter,
        IWorkflowConnectorRunner connectorRunner,
        IWorkflowDynamicAssigneeService dynamicAssignees,
        ILogger<StartWorkflowCommandHandler> logger,
        IAgentJobClient? agentJobClient = null,
        SaaSApp.SharedKernel.Billing.ICreditGate? creditGate = null,
        IWorkflowJsonStorageService? workflowJson = null,
        IWorkflowInstanceFormStore? instanceForms = null,
        IFormJsonStorageService? formJsons = null,
        IWorkflowFtpStepJobClient? ftpStepJobClient = null,
        IWorkflowPromptAgentStepJobClient? promptAgentJobClient = null,
        IWorkflowClassificationStepJobClient? classificationJobClient = null,
        IWorkflowRequestRenumberService? renumber = null)
    {
        _renumber = renumber;
        _ftpStepJobClient = ftpStepJobClient;
        _promptAgentJobClient = promptAgentJobClient;
        _classificationJobClient = classificationJobClient;
        _workflowJson = workflowJson;
        _instanceForms = instanceForms;
        _formJsons = formJsons;
        _creditGate = creditGate;
        _dynamicAssignees = dynamicAssignees;
        _repository = repository;
        _unitOfWork = unitOfWork;
        _tenantContext = tenantContext;
        _currentUserProvider = currentUserProvider;
        _tableCreator = tableCreator;
        _startBootstrap = startBootstrap;
        _ticketNumbers = ticketNumbers;
        _apAgentPythonJobClient = apAgentPythonJobClient;
        _ftlAgentJobClient = ftlAgentJobClient;
        _agentJobClient = agentJobClient;
        _apAgentPythonPipeline = apAgentPythonPipeline;
        _apAgentJobProgress = apAgentJobProgress;
        _security = security;
        _mjbMailStarter = mjbMailStarter;
        _emlAttachmentExtraction = emlAttachmentExtraction;
        _insightQueue = insightQueue;
        _conditionRouter = conditionRouter;
        _connectorRunner = connectorRunner;
        _logger = logger;
    }

    public async Task<StartWorkflowCommandResult> Handle(StartWorkflowCommand request, CancellationToken cancellationToken)
    {
        var tenantId = _tenantContext.TenantId ?? throw new InvalidOperationException("Tenant context is required.");
        var userId = _currentUserProvider.GetUserId() ?? throw new InvalidOperationException("User context is required.");

        // Hard block at 0 credits: no new request from any source (web, API, mail, FTP, connectors). Running ones go on.
        if (_creditGate is not null)
            await _creditGate.EnsureCreditsAsync(tenantId, 1, cancellationToken);

        var workflow = await _repository.GetByIdWithStepsAsync(request.WorkflowId, cancellationToken);
        if (workflow == null || workflow.IsDeleted || workflow.TenantId != tenantId)
            throw new InvalidOperationException("Workflow not found.");

        if (!await _security.CanAccessWorkflowAsync(request.WorkflowId, userId, cancellationToken))
            throw new InvalidOperationException("You do not have access to this workflow.");

        if (workflow.Status != WorkflowStatus.Active)
            throw new InvalidOperationException("Only active workflows can be started.");

        // A picked start action must be the first step's own, before a request number is used.
        if (!string.IsNullOrWhiteSpace(request.StartAction)
            && !WorkflowStepActionsHelper.ParseActions(workflow.Steps.OrderBy(s => s.Order).FirstOrDefault()?.ActionsJson)
                .Any(a => string.Equals(a.ProceedAction?.Trim(), request.StartAction.Trim(), StringComparison.OrdinalIgnoreCase)))
            throw new WorkflowStartActionException(request.StartAction.Trim());

        // Multi-form workflows: check the forms the requester filled before a request number is used.
        var multiFormRows = await PrepareMultiFormRowsAsync(workflow.Id, request.Forms, cancellationToken);

        // MJB file start (no mail): store under monitor/Ramco_mjb, open the ticket, queue classification.
        // The mail starter calls start again without the file, so this branch does not run twice.
        if (MjbUsAgent.IsThisWorkflow(workflow.Id, tenantId)
            && request.Attachment is { Content.Length: > 0 } mjbFile)
        {
            return await _mjbMailStarter.StartAsync(
                workflow,
                mjbFile.Content,
                mjbFile.FileName,
                mjbFile.ContentType,
                fromEmail: null,
                subject: null,
                receivedAtUtc: null,
                messageId: null,
                cancellationToken);
        }

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await _tableCreator.EnsureWorkflowTablesForStartAsync(workflow.Id, connectionString, cancellationToken);
        await _apAgentJobProgress.EnsureProgressTableAsync(cancellationToken);

        // Dynamic User as the first stage: refuse a bad value now, before a request number and request exist.
        await _dynamicAssignees.ValidateStartAsync(
            workflow.Id,
            workflow.Steps.OrderBy(s => s.Order).ToList(),
            request.FormDataFields,
            cancellationToken,
            request.StartAction);

        // Times limited to "Between two other Time fields" (e.g. a shift window).
        if (_formJsons != null && !string.IsNullOrWhiteSpace(workflow.FormId) && request.FormDataFields is { Count: > 0 })
        {
            var timeError = FormTimeRangeRules.FindViolation(
                await _formJsons.GetFormJsonAsync(workflow.FormId, cancellationToken), request.FormDataFields);
            if (timeError != null)
                throw new WorkflowDynamicAssignmentException(timeError);
        }

        var allocation = await _ticketNumbers.AllocateNextAsync(
            workflow.Id, request.FormDataFields, workflow.FormId, cancellationToken);

        var instance = WorkflowInstance.Create(
            tenantId,
            workflow.Id,
            workflow.Name,
            workflow.Version,
            userId,
            request.Context,
            referenceNumber: allocation.Number);
        instance.Start();

        foreach (var step in workflow.Steps.OrderBy(s => s.Order))
        {
            var stepInstance = WorkflowStepInstance.Create(
                instance.Id,
                step.Id,
                step.Name,
                step.StepType,
                step.Order,
                step.AssignedToUserId,
                step.AssignedToRole,
                step.ActivityId,
                step.StageType);
            instance.AddStepInstance(stepInstance);
        }

        var firstStep = instance.StepInstances.OrderBy(s => s.Order).FirstOrDefault();
        if (firstStep != null)
        {
            firstStep.Start();
            instance.SetCurrentStep(firstStep.Id);
        }

        if (workflow.Sla != null)
        {
            var instanceSla = WorkflowInstanceSla.Create(
                instance.Id,
                workflow.Sla.Priority,
                workflow.Sla.ResponseTimeMinutes,
                workflow.Sla.ResolutionTimeMinutes,
                workflow.Sla.EscalationTimeMinutes);
            instance.SetSla(instanceSla);
            if (firstStep != null)
                instanceSla.MarkResponseAchieved();
        }

        await _repository.AddInstanceAsync(instance, cancellationToken);
        await _unitOfWork.SaveChangesAsync(cancellationToken);
        if (_renumber != null)
            await _renumber.TrackAsync(workflow.Id, instance.Id, allocation, cancellationToken);

        Stream? attachmentStream = null;
        if (request.Attachment is { Content.Length: > 0 } att)
            attachmentStream = new MemoryStream(att.Content);

        // True once a failed attempt has been removed again, so the caller can safely submit it again.
        var discarded = false;
        try
        {
            var orderedSteps = workflow.Steps.OrderBy(s => s.Order).ToList();
            var dedicatedApAgent = WorkflowStepTransitionHelper.TryResolveDedicatedApAgentStep(orderedSteps);

            var progress = new WorkflowStartProgress();
            WorkflowStartBootstrapResult bootstrap;
            try
            {
                // Stored before the start moves on, so a "By forms filled" condition right after Start can read them.
                if (multiFormRows is { Count: > 0 } && _instanceForms != null)
                    await _instanceForms.SaveAsync(workflow.Id, instance.Id, multiFormRows, userId, cancellationToken);

                bootstrap = await _startBootstrap.RunAsync(
                    new WorkflowStartBootstrapRequest(
                        workflow,
                        instance,
                        userId,
                        StartTransactionId: null,
                        request.EnvType,
                        attachmentStream,
                        request.Attachment?.FileName,
                        request.Attachment?.ContentType,
                        request.FormDataFields,
                        request.FormLineItemsJson,
                        request.StagedFiles,
                        request.ExtraAttachments,
                        request.AttachmentBlobPath,
                        request.StartAction,
                        progress),
                    cancellationToken);
            }
            catch when (!progress.CannotBeUndone)
            {
                // The request is saved before its first step runs. Nothing has been stored or sent yet, and the
                // caller submits again, so this attempt must not stay behind as a pending request.
                try
                {
                    await _repository.DiscardInstanceAsync(instance, CancellationToken.None);
                    discarded = true;
                }
                catch (Exception cleanup)
                {
                    _logger.LogError(cleanup, "Could not remove the failed start of instance {InstanceId}.", instance.Id);
                }

                throw;
            }

            // The bootstrap can write form values the start request did not carry (a staged file, for one).
            if (_renumber != null
                && await _renumber.RenumberAsync(workflow.Id, instance.Id, cancellationToken) is { } renumbered)
                instance.Renumber(renumbered);

            _logger.LogInformation(
                "Started workflow {WorkflowId}: instance {WorkflowInstanceId}, first transaction {FirstTransactionId}, current transaction {CurrentTransactionId}",
                workflow.Id,
                instance.Id,
                bootstrap.FirstTransactionId,
                bootstrap.CurrentTransactionId);

            // AI insight for the first step owner; generated in the background, never blocks or fails the start.
            _insightQueue.Enqueue(new WorkflowInsightGenerateRequest(
                tenantId,
                userId,
                workflow.Id,
                instance.Id,
                WorkflowInsightTrigger.Start));

            string? apAgentJobId = null;
            object? pythonInput = null;
            // Empty/omitted → null (agents full plan). Non-empty → subset for /chat.
            var skills = ApAgentStartPayloadJson.NormalizeSkills(request.Skills);
            var formDataJson = ApAgentStartPayloadJson.MergeSkillsIntoPayloadJson(
                bootstrap.FormDataJson,
                skills);
            var startPayload = ApAgentStartPayloadJson.MergeSkillsIntoStartPayload(
                bootstrap.StartPayload,
                skills);

            // Only enqueue Hangfire when the caller opted in (file attached / email ingest).
            // Do not queue for every ticket that merely has an AP_AGENT step in the designer.
            if (request.TriggerApAgentPythonJob
                && dedicatedApAgent != null
                && !string.IsNullOrWhiteSpace(formDataJson))
            {
                var existingJobId = await _apAgentJobProgress.GetLatestActiveJobIdForInstanceAsync(
                    instance.Id,
                    cancellationToken);
                if (!string.IsNullOrWhiteSpace(existingJobId))
                {
                    apAgentJobId = existingJobId;
                    _logger.LogInformation(
                        "AP Agent job {JobId} already active for instance {InstanceId}; skipping enqueue.",
                        apAgentJobId,
                        instance.Id);
                }
                else
                {
                    var jobArgs = new ApAgentPythonJobArgs(
                        tenantId,
                        userId,
                        request.WorkflowId,
                        instance.Id,
                        formDataJson,
                        Skills: skills);

                    apAgentJobId = await _apAgentPythonJobClient.EnqueueAsync(jobArgs, cancellationToken);

                    var chatJson = _apAgentPythonPipeline.BuildChatRequestJson(jobArgs, apAgentJobId);
                    pythonInput = JsonSerializer.Deserialize<JsonElement>(chatJson);

                    _logger.LogInformation(
                        "Enqueued AP Agent Python job {JobId} for instance {InstanceId}.",
                        apAgentJobId,
                        instance.Id);
                }
            }
            else if (dedicatedApAgent != null && !request.TriggerApAgentPythonJob)
            {
                _logger.LogInformation(
                    "Skipping AP Agent Hangfire enqueue for instance {InstanceId} (TriggerApAgentPythonJob=false).",
                    instance.Id);
            }
            else if (dedicatedApAgent == null && request.Attachment is { Content.Length: > 0 })
            {
                var qualifyStep = orderedSteps.FirstOrDefault(s => FtlAgentStepDetector.IsQualifyAgent(s) && !AgentStepDetector.IsAgentStep(s));
                if (qualifyStep != null)
                {
                    try
                    {
                        var qualifyActivityId = !string.IsNullOrWhiteSpace(qualifyStep.ActivityId)
                            ? qualifyStep.ActivityId!
                            : qualifyStep.Id.ToString("D");
                        var ftlJobId = await _ftlAgentJobClient.EnqueueAsync(
                            new FtlAgentJobArgs(
                                tenantId,
                                userId,
                                request.WorkflowId,
                                instance.Id,
                                qualifyActivityId,
                                FtlAgentStepDetector.Qualifier,
                                workflow.RepositoryId,
                                workflow.FormId),
                            cancellationToken);
                        apAgentJobId = ftlJobId;
                        pythonInput = JsonSerializer.SerializeToElement(new
                        {
                            session_id = ftlJobId,
                            intent = "ftl_qualifier",
                            file = request.Attachment?.FileName,
                            workflowId = request.WorkflowId,
                            instanceId = instance.Id,
                            repositoryId = workflow.RepositoryId,
                            formId = workflow.FormId,
                            apAgentJobId = ftlJobId
                        });
                        _logger.LogInformation(
                            "Enqueued FTL qualifier job {JobId} for instance {InstanceId}. Start returns the qualifier input; move-next runs after the agent output.",
                            ftlJobId,
                            instance.Id);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "FTL qualifier enqueue failed for instance {InstanceId}.", instance.Id);
                    }
                }
            }

            // RFQ / quote-request starts often archive a .eml: pull embedded PDF/PNG (etc.) into
            // their own attachments. Deduped by content hash; failure never blocks ticket start.
            // WatchFox also calls this — second run is a no-op for already-extracted parts.
            if (ShouldExtractEmlAttachments(request))
            {
                try
                {
                    var extraction = await _emlAttachmentExtraction.ExtractAsync(
                        tenantId,
                        request.WorkflowId,
                        instance.Id,
                        userId,
                        sourceRepositoryId: null,
                        sourceItemId: null,
                        cancellationToken);

                    _logger.LogInformation(
                        "Start workflow instance {InstanceId}: extracted {ExtractedCount} embedded attachment(s) from {SourceFileName}, skipped {SkippedCount}.",
                        instance.Id,
                        extraction.Extracted.Count,
                        extraction.SourceFileName,
                        extraction.Skipped.Count);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(
                        ex,
                        "Start workflow instance {InstanceId}: .eml attachment extraction failed; ticket still started.",
                        instance.Id);
                }
            }

            // Generic Agent step the ticket is on right after the start: queue it now. The start bootstrap submits the START step and
            // moves the ticket to the next step itself (move-next never runs), so this is usually the SECOND step; it is the first
            // step only when the workflow has no START step in front of it. A later Agent step is queued by move-next when a person
            // moves the ticket there. A failed enqueue never fails the start.
            if (_agentJobClient != null
                && apAgentJobId == null
                && dedicatedApAgent == null
                && AgentStepDetector.StepToQueueOnStart(orderedSteps, instance) is { } firstAgentCandidate)
            {
                try
                {
                    apAgentJobId = await _agentJobClient.EnqueueAsync(
                        new AgentJobArgs(
                            tenantId,
                            userId,
                            request.WorkflowId,
                            instance.Id,
                            AgentStepDetector.ActivityIdOf(firstAgentCandidate),
                            workflow.FormId,
                            workflow.RepositoryId),
                        cancellationToken);
                    _logger.LogInformation(
                        "Enqueued Agent job {JobId} for first step of instance {InstanceId}.",
                        apAgentJobId,
                        instance.Id);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Agent enqueue failed for first step of instance {InstanceId}.", instance.Id);
                }
            }

            // FTP step right after the start (e.g. Gmail → FTP): queue its upload now, as move-next does when a
            // ticket arrives on one later. MJB_US runs its own pipeline. A failed enqueue never fails the start.
            if (_ftpStepJobClient != null
                && apAgentJobId == null
                && dedicatedApAgent == null
                && !MjbUsAgent.IsThisWorkflow(instance.WorkflowId, instance.TenantId))
            {
                var currentStepId = instance.StepInstances
                    .FirstOrDefault(s => s.Id == instance.CurrentStepInstanceId)?.WorkflowStepId;
                if (orderedSteps.FirstOrDefault(s => s.Id == currentStepId) is { } ftpStep
                    && WorkflowFtpStep.IsFtpStep(ftpStep))
                {
                    var activityId = AgentStepDetector.ActivityIdOf(ftpStep);
                    try
                    {
                        var ftpJobId = await _ftpStepJobClient.EnqueueAsync(
                            new WorkflowFtpStepJobArgs(
                                tenantId,
                                userId,
                                request.WorkflowId,
                                instance.Id,
                                activityId,
                                workflow.FormId),
                            cancellationToken);
                        _logger.LogInformation(
                            "Enqueued FTP step job {JobId} for first step of instance {InstanceId} activity {ActivityId}.",
                            ftpJobId,
                            instance.Id,
                            activityId);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "FTP step enqueue failed for first step of instance {InstanceId}.", instance.Id);
                    }
                }
            }

            // Prompt agent step right after the start (e.g. Gmail → Prompt agent): queue its run now, as move-next does.
            if (_promptAgentJobClient != null && apAgentJobId == null && dedicatedApAgent == null)
            {
                var currentStepId = instance.StepInstances
                    .FirstOrDefault(s => s.Id == instance.CurrentStepInstanceId)?.WorkflowStepId;
                if (orderedSteps.FirstOrDefault(s => s.Id == currentStepId) is { } promptStep
                    && WorkflowPromptAgentStep.IsPromptAgentStep(promptStep))
                {
                    var activityId = AgentStepDetector.ActivityIdOf(promptStep);
                    try
                    {
                        var promptJobId = await _promptAgentJobClient.EnqueueAsync(
                            new WorkflowPromptAgentStepJobArgs(
                                tenantId, userId, request.WorkflowId, instance.Id, activityId, workflow.FormId),
                            cancellationToken);
                        _logger.LogInformation(
                            "Enqueued Prompt agent job {JobId} for first step of instance {InstanceId} activity {ActivityId}.",
                            promptJobId, instance.Id, activityId);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "Prompt agent enqueue failed for first step of instance {InstanceId}.", instance.Id);
                    }
                }
            }

            // Classification step right after the start (a mail or a user entry form): queue its run now, as move-next does.
            if (_classificationJobClient != null && apAgentJobId == null && dedicatedApAgent == null)
            {
                var currentStepId = instance.StepInstances
                    .FirstOrDefault(s => s.Id == instance.CurrentStepInstanceId)?.WorkflowStepId;
                if (orderedSteps.FirstOrDefault(s => s.Id == currentStepId) is { } classificationStep
                    && WorkflowClassificationStep.IsClassificationStep(classificationStep))
                {
                    try
                    {
                        await _classificationJobClient.EnqueueAsync(
                            new WorkflowClassificationStepJobArgs(
                                tenantId, userId, request.WorkflowId, instance.Id,
                                AgentStepDetector.ActivityIdOf(classificationStep), workflow.FormId),
                            cancellationToken);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "Classification enqueue failed for first step of instance {InstanceId}.", instance.Id);
                    }
                }
            }

            // First stage after Start is a condition or connector block: run it and move on now.
            // AP Agent workflows open the AP_AGENT step instead, so they never stop on one here.
            // A condition that moves on runs any connector after it itself (in move-next).
            if (dedicatedApAgent == null)
            {
                // Start fans out to several blocks (e.g. a Manual User and Workflow Connectors): the ticket
                // waits on the real step, and the connectors start their connected workflows now.
                var currentDefinitionStepId = instance.StepInstances
                    .FirstOrDefault(s => s.Id == instance.CurrentStepInstanceId)?.WorkflowStepId;
                if (orderedSteps.FirstOrDefault() is { } startDefinition)
                    await _connectorRunner.StartFanOutAsync(
                        instance.Id, startDefinition, review: null, currentDefinitionStepId, cancellationToken);

                if (await _conditionRouter.TryRouteAsync(instance.Id, cancellationToken: cancellationToken) == null)
                    await _connectorRunner.TryRunAsync(instance.Id, cancellationToken: cancellationToken);
            }

            return new StartWorkflowCommandResult(
                instance.Id,
                bootstrap.FirstTransactionId,
                bootstrap.CurrentTransactionId,
                bootstrap.FormEntryId,
                bootstrap.ApAgentStepInstanceId,
                formDataJson,
                bootstrap.FormDataBlobPath,
                startPayload,
                apAgentJobId,
                skills,
                pythonInput,
                RequestNo: instance.ReferenceNumber!);
        }
        catch (Exception ex) when (!discarded)
        {
            // The request stays. The API says so, to stop the screen offering to submit the same thing again.
            ex.Data[StartWorkflowCommand.RequestKeptKey] = true;
            throw;
        }
        finally
        {
            if (attachmentStream != null)
                await attachmentStream.DisposeAsync();
        }
    }

    private static bool ShouldExtractEmlAttachments(StartWorkflowCommand request)
    {
        if (request.Attachment is { } att && LooksLikeEml(att.FileName, att.ContentType))
            return true;

        if (request.StagedFiles is { Count: > 0 })
        {
            foreach (var staged in request.StagedFiles)
            {
                if (LooksLikeEml(staged.FileName, contentType: null))
                    return true;
            }
        }

        return false;
    }

    private static bool LooksLikeEml(string? fileName, string? contentType)
    {
        if (!string.IsNullOrWhiteSpace(fileName)
            && fileName.EndsWith(".eml", StringComparison.OrdinalIgnoreCase))
            return true;

        return !string.IsNullOrWhiteSpace(contentType)
            && (contentType.Contains("rfc822", StringComparison.OrdinalIgnoreCase)
                || contentType.Equals("message/rfc822", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// The connected forms to store for a new multi-form request, in the workflow's tab order: one row per form,
    /// filled or not. Null for one-form workflows. Throws <see cref="WorkflowMultiFormSelectionException"/> when the
    /// requester's choice breaks the workflow's settings.
    /// </summary>
    private async Task<IReadOnlyList<WorkflowInstanceFormWrite>?> PrepareMultiFormRowsAsync(
        Guid workflowId,
        IReadOnlyList<WorkflowInstanceFormWrite>? submitted,
        CancellationToken cancellationToken)
    {
        if (_workflowJson == null)
            return null;

        var json = await _workflowJson.GetWorkflowJsonAsync(workflowId, cancellationToken);
        var settings = WorkflowMultiForm.ReadSettings(json);
        if (!settings.Enabled)
            return null;

        submitted ??= [];
        var filledIds = submitted.Where(f => f.Filled).Select(f => f.FormId).ToList();
        if (WorkflowMultiForm.ValidateStartSelection(settings, filledIds) is { } error)
            throw new WorkflowMultiFormSelectionException(error);

        return settings.Forms
            .Select(form =>
            {
                var sent = submitted.FirstOrDefault(f => WorkflowMultiForm.SameId(f.FormId, form.FormId));
                return sent is { Filled: true }
                    ? new WorkflowInstanceFormWrite(form.FormId, true, NormalizeValues(sent.ValuesJson))
                    : new WorkflowInstanceFormWrite(form.FormId, false, "{}");
            })
            .ToList();
    }

    /// <summary>Values must be a JSON object; anything else is stored as an empty object.</summary>
    private static string NormalizeValues(string? valuesJson)
    {
        if (string.IsNullOrWhiteSpace(valuesJson))
            return "{}";
        try
        {
            using var doc = JsonDocument.Parse(valuesJson);
            return doc.RootElement.ValueKind == JsonValueKind.Object ? doc.RootElement.GetRawText() : "{}";
        }
        catch (JsonException)
        {
            return "{}";
        }
    }
}
