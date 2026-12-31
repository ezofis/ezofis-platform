using SaaSApp.Workflow.Application.Forms;
using MediatR;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

public sealed class MoveToNextStepCommandHandler : IRequestHandler<MoveToNextStepCommand, MoveToNextStepCommandResult>
{
    private readonly IWorkflowRepository _repository;
    private readonly IDynamicTableRepository _dynamicTableRepository;
    private readonly IWorkflowLegacyTransactionSyncService _legacyTransactionSync;
    private readonly IWorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IWorkflowApAgentMoveNextService _apAgentMoveNext;
    private readonly IWorkflowEzfbFormDataLoader _ezfbFormDataLoader;
    private readonly IWorkflowPdfGenerationService _pdfGeneration;
    private readonly IWorkflowAttachmentPdfConversionService? _attachmentPdfConversion;
    private readonly IWorkflowAttachmentSignGate? _attachmentSignGate;
    private readonly IWorkflowMoveNotificationService _moveNotifications;
    private readonly IHanaCloudPurchaseOrderService _hanaPurchaseOrders;
    private readonly IWorkflowJsonStorageService _workflowJsonStorage;
    private readonly IWorkflowSecurityService _workflowSecurity;
    private readonly IUnitOfWork _unitOfWork;
    private readonly ICurrentUserProvider _currentUserProvider;
    private readonly IFtlAgentJobClient _ftlAgentJobClient;
    private readonly IAgentJobClient? _agentJobClient;
    private readonly IWorkflowFtpStepJobClient? _ftpStepJobClient;
    private readonly IWorkflowPromptAgentStepJobClient? _promptAgentJobClient;
    private readonly IWorkflowClassificationStepJobClient? _classificationJobClient;
    private readonly IApAgentJobProgressService _apAgentJobProgress;
    private readonly IQuanticsFormSyncJobClient _quanticsFormSync;
    private readonly IWorkflowEndSyncService _endSync;
    private readonly IWorkflowInsightQueue _insightQueue;
    private readonly IWorkflowConditionRouter _conditionRouter;
    private readonly IWorkflowConnectorRunner _connectorRunner;
    private readonly ILogger<MoveToNextStepCommandHandler> _logger;

    private readonly IFormJsonStorageService? _formJsons;
    private readonly IWorkflowFormCompletionGate? _formCompletionGate;
    private readonly IWorkflowRequestRenumberService? _renumber;

    public MoveToNextStepCommandHandler(
        IWorkflowRepository repository,
        IDynamicTableRepository dynamicTableRepository,
        IWorkflowLegacyTransactionSyncService legacyTransactionSync,
        IWorkflowLegacyMailboxSyncService mailboxSync,
        IWorkflowApAgentMoveNextService apAgentMoveNext,
        IWorkflowEzfbFormDataLoader ezfbFormDataLoader,
        IWorkflowPdfGenerationService pdfGeneration,
        IWorkflowMoveNotificationService moveNotifications,
        IHanaCloudPurchaseOrderService hanaPurchaseOrders,
        IWorkflowJsonStorageService workflowJsonStorage,
        IWorkflowSecurityService workflowSecurity,
        IUnitOfWork unitOfWork,
        ICurrentUserProvider currentUserProvider,
        IFtlAgentJobClient ftlAgentJobClient,
        IApAgentJobProgressService apAgentJobProgress,
        IQuanticsFormSyncJobClient quanticsFormSync,
        IWorkflowEndSyncService endSync,
        IWorkflowInsightQueue insightQueue,
        IWorkflowConditionRouter conditionRouter,
        IWorkflowConnectorRunner connectorRunner,
        ILogger<MoveToNextStepCommandHandler> logger,
        IAgentJobClient? agentJobClient = null,
        IWorkflowAttachmentPdfConversionService? attachmentPdfConversion = null,
        IWorkflowAttachmentSignGate? attachmentSignGate = null,
        IFormJsonStorageService? formJsons = null,
        IWorkflowFormCompletionGate? formCompletionGate = null,
        IWorkflowFtpStepJobClient? ftpStepJobClient = null,
        IWorkflowPromptAgentStepJobClient? promptAgentJobClient = null,
        IWorkflowClassificationStepJobClient? classificationJobClient = null,
        IWorkflowRequestRenumberService? renumber = null)
    {
        _renumber = renumber;
        _ftpStepJobClient = ftpStepJobClient;
        _promptAgentJobClient = promptAgentJobClient;
        _classificationJobClient = classificationJobClient;
        _formCompletionGate = formCompletionGate;
        _formJsons = formJsons;
        _attachmentPdfConversion = attachmentPdfConversion;
        _attachmentSignGate = attachmentSignGate;
        _repository = repository;
        _dynamicTableRepository = dynamicTableRepository;
        _legacyTransactionSync = legacyTransactionSync;
        _mailboxSync = mailboxSync;
        _apAgentMoveNext = apAgentMoveNext;
        _ezfbFormDataLoader = ezfbFormDataLoader;
        _pdfGeneration = pdfGeneration;
        _moveNotifications = moveNotifications;
        _hanaPurchaseOrders = hanaPurchaseOrders;
        _workflowJsonStorage = workflowJsonStorage;
        _workflowSecurity = workflowSecurity;
        _unitOfWork = unitOfWork;
        _currentUserProvider = currentUserProvider;
        _ftlAgentJobClient = ftlAgentJobClient;
        _agentJobClient = agentJobClient;
        _apAgentJobProgress = apAgentJobProgress;
        _quanticsFormSync = quanticsFormSync;
        _endSync = endSync;
        _insightQueue = insightQueue;
        _conditionRouter = conditionRouter;
        _connectorRunner = connectorRunner;
        _logger = logger;
    }

    public async Task<MoveToNextStepCommandResult> Handle(MoveToNextStepCommand request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.ActivityId))
            throw new ArgumentException("activityId is required.");

        var userId = _currentUserProvider.GetUserId() ?? throw new InvalidOperationException("User context is required.");

        var instance = await _repository.GetInstanceByIdAsync(request.WorkflowInstanceId, cancellationToken);
        if (instance == null)
            throw new InvalidOperationException("Workflow instance not found.");

        // Document e-Sign step option: a chosen signer must sign before Approve/Submit
        // (Reject/Forward/Return/Cancel are never blocked). Shown to the user as the error.
        if (!request.IsReinitiate && _attachmentSignGate != null)
        {
            var missingSignature = await _attachmentSignGate.GetMissingSignatureMessageAsync(
                instance.WorkflowId, instance.Id, request.ActivityId, request.Review, userId, cancellationToken);
            if (missingSignature != null)
                throw new InvalidOperationException(missingSignature);
        }

        if (instance.Status == WorkflowInstanceStatus.Completed)
        {
            var legacyFlowStatus = await _legacyTransactionSync.GetLegacyProcessFlowStatusAsync(
                instance.WorkflowId,
                instance.Id,
                instance.ReferenceNumber,
                cancellationToken);

            // Allow move-next when legacy process is still running (FlowStatus = 0), e.g. after manual reset for testing.
            if (legacyFlowStatus == 0)
            {
                instance.Reopen(userId);
                await _repository.UpdateInstanceAsync(instance, cancellationToken);
                await _unitOfWork.SaveChangesAsync(cancellationToken);
            }
            else
                throw new InvalidOperationException("Workflow is already completed.");
        }

        if (instance.Status == WorkflowInstanceStatus.Cancelled)
            throw new InvalidOperationException("Workflow is cancelled.");

        var lineItemsJson = request.FormLineItemsJson;
        var formId = !string.IsNullOrWhiteSpace(request.FormId)
            ? request.FormId
            : request.ApAgent?.FormId;
        var formEntryId = ResolveFormEntryId(request);

        if (string.IsNullOrWhiteSpace(formId) || formEntryId is null || formEntryId == Guid.Empty)
        {
            var fromProcess = await _mailboxSync.TryGetProcessFormIdentityAsync(
                instance.WorkflowId,
                instance.Id,
                cancellationToken);
            if (fromProcess != null)
            {
                if (string.IsNullOrWhiteSpace(formId) && !string.IsNullOrWhiteSpace(fromProcess.Value.FormId))
                    formId = fromProcess.Value.FormId;
                if ((formEntryId is null || formEntryId == Guid.Empty)
                    && fromProcess.Value.FormEntryId is { } processEntry && processEntry != Guid.Empty)
                    formEntryId = processEntry;
            }
        }

        // Stage option "Must complete" on a connected form. Checked before anything is written.
        if (!request.IsReinitiate && _formCompletionGate != null)
        {
            // A caller may name the step by its own id; the stage settings are kept under the designer block id.
            var steps = (await _repository.GetByIdWithStepsAsync(instance.WorkflowId, cancellationToken))?.Steps;
            var actedOn = steps is null ? null : ResolveStepByActivityId(steps.ToList(), request.ActivityId);
            var blockId = string.IsNullOrWhiteSpace(actedOn?.ActivityId) ? request.ActivityId : actedOn.ActivityId;
            var incomplete = await _formCompletionGate.GetIncompleteFormMessageAsync(
                instance.WorkflowId, instance.Id, blockId, request.Review, userId,
                new WorkflowSubmittedForm(formId, formEntryId, request.SubmittedFormDataJson), actedOn?.Name, cancellationToken);
            if (incomplete != null)
                throw new WorkflowFormIncompleteException(incomplete);
        }

        // Times limited to "Between two other Time fields" (e.g. a shift window).
        if (_formJsons != null && !string.IsNullOrWhiteSpace(formId) && request.FormDataFields is { Count: > 0 })
        {
            var timeError = FormTimeRangeRules.FindViolation(
                await _formJsons.GetFormJsonAsync(formId, cancellationToken), request.FormDataFields);
            if (timeError != null)
                throw new WorkflowDynamicAssignmentException(timeError);
        }

        if (!string.IsNullOrWhiteSpace(formId)
            && formEntryId is { } reqEntryId && reqEntryId != Guid.Empty
            && HasUserFormData(request))
        {
            await _apAgentMoveNext.ApplyFormDataToEzfbAsync(
                formId,
                reqEntryId,
                request.FormDataFields ?? new Dictionary<string, string>(),
                lineItemsJson,
                cancellationToken);
        }

        var workflow = await _repository.GetByIdWithStepsAsync(instance.WorkflowId, cancellationToken);
        if (workflow == null || workflow.IsDeleted)
            throw new InvalidOperationException("Workflow not found.");

        var orderedSteps = workflow.Steps.OrderBy(s => s.Order).ToList();
        if (orderedSteps.Count == 0)
            throw new InvalidOperationException("Workflow has no steps defined.");

        var targetDefinitionStep = ResolveStepByActivityId(orderedSteps, request.ActivityId);
        if (targetDefinitionStep == null)
            throw new InvalidOperationException($"No workflow step found for activityId '{request.ActivityId.Trim()}'.");

        WorkflowStep? overrideNextStep = null;
        if (!string.IsNullOrWhiteSpace(request.TargetActivityId))
        {
            overrideNextStep = ResolveStepByActivityId(orderedSteps, request.TargetActivityId)
                ?? throw new InvalidOperationException(
                    $"No workflow step found for target activityId '{request.TargetActivityId.Trim()}'.");
            if (string.IsNullOrWhiteSpace(request.Review))
                throw new InvalidOperationException("A review is required to move to a target activity.");
        }

        var isApAgentMoveNext = ApAgentStepDetector.IsApAgentMoveNext(targetDefinitionStep, request.ActivityId);
        var isApAgentStep = WorkflowStepTransitionHelper.IsApAgentStep(targetDefinitionStep) || isApAgentMoveNext;
        var routesByAction = WorkflowStepActionsHelper.HasMatchingAction(targetDefinitionStep, request.Review)
            || WorkflowStepTransitionHelper.IsApproveReview(request.Review)
            || (isApAgentStep && WorkflowStepTransitionHelper.IsApAgentDecisionReview(request.Review));

        if (string.IsNullOrWhiteSpace(formId))
            formId = request.ApAgent?.FormId;
        if (formEntryId is null || formEntryId == Guid.Empty)
            formEntryId = ResolveFormEntryId(request);

        if (isApAgentStep && !string.IsNullOrWhiteSpace(request.Review) && !routesByAction)
        {
            if (request.ApAgent != null)
            {
                await _apAgentMoveNext.SaveAgentValidationAsync(
                    instance.WorkflowId,
                    instance.Id,
                    targetDefinitionStep,
                    userId,
                    request.ApAgent,
                    legacyTransactionId: null,
                    cancellationToken);
            }

            // Still push po_row → form even when review does not advance the workflow.
            if (!string.IsNullOrWhiteSpace(formId) && formEntryId is { } entry && entry != Guid.Empty)
            {
                await _apAgentMoveNext.ApplyPoRowFromStoredAgentValidationAsync(
                    instance.WorkflowId,
                    instance.Id,
                    formId!,
                    formEntryId.Value,
                    request.ApAgent?.AiAgentResponseJson,
                    cancellationToken);
            }

            await NotifyMoveAsync(
                workflow,
                instance,
                request.Review,
                targetDefinitionStep,
                nextStep: null,
                submittedModifiedByUserId: userId,
                receivedCreatedByUserId: userId,
                cancellationToken);

            return new MoveToNextStepCommandResult(
                true,
                "AP agent review recorded; workflow not advanced (review is not Approve).",
                null,
                null,
                null,
                WorkflowCompleted: false);
        }

        if (isApAgentStep && routesByAction)
        {
            var apStepInstance = WorkflowStepTransitionHelper.FindStepInstance(instance, targetDefinitionStep.Id);
            if (apStepInstance == null)
                throw new InvalidOperationException(
                    $"No workflow step instance for AP agent activity '{request.ActivityId.Trim()}'.");

            if (apStepInstance.Status == StepInstanceStatus.Completed)
            {
                var nextAfterAp = orderedSteps
                    .Where(s => s.Order > targetDefinitionStep.Order)
                    .OrderBy(s => s.Order)
                    .FirstOrDefault();
                var nextInstance = nextAfterAp != null
                    ? WorkflowStepTransitionHelper.FindStepInstance(instance, nextAfterAp.Id)
                    : null;

                await NotifyMoveAsync(
                    workflow,
                    instance,
                    request.Review,
                    targetDefinitionStep,
                    nextAfterAp,
                    submittedModifiedByUserId: userId,
                    receivedCreatedByUserId: userId,
                    cancellationToken,
                    workflowCompleted: instance.Status == WorkflowInstanceStatus.Completed);

                return new MoveToNextStepCommandResult(
                    true,
                    "AP agent step already completed.",
                    nextInstance?.Id,
                    nextAfterAp?.Name,
                    nextAfterAp?.Order,
                    instance.Status == WorkflowInstanceStatus.Completed,
                    instance.Id);
            }

            if (apStepInstance.Status is not (StepInstanceStatus.InProgress or StepInstanceStatus.WaitingForApproval))
                throw new InvalidOperationException(
                    $"AP agent step is not active (status: {apStepInstance.Status}).");
        }

        // Apply po_row from request AIAGENTResponse (preferred) or stored validation → ezfb BEFORE inbox snapshot.
        var appliedPoRowToEzfb = false;
        if (isApAgentMoveNext
            && !string.IsNullOrWhiteSpace(formId)
            && formEntryId is { } poEntry && poEntry != Guid.Empty)
        {
            await _apAgentMoveNext.ApplyPoRowFromStoredAgentValidationAsync(
                instance.WorkflowId,
                instance.Id,
                formId!,
                formEntryId.Value,
                request.ApAgent?.AiAgentResponseJson,
                cancellationToken);
            // Always prefer ezfb for inbox after AP-agent move-next (full row incl. PO Amount/Date/Line Item).
            appliedPoRowToEzfb = true;
        }

        // The form is saved and the request still open: last chance to bring its number in line before
        // a completing action locks it. Also covers values written straight to the table by an agent.
        if (_renumber != null
            && await _renumber.RenumberAsync(instance.WorkflowId, instance.Id, cancellationToken) is { } renumbered)
            instance.Renumber(renumbered);

        // After po_row → ezfb, prefer ezfb for inbox (client formData usually omits PO Amount/Date/Line Item).
        var mailboxForm = await BuildMailboxFormSnapshotAsync(
            request,
            formId,
            formEntryId,
            cancellationToken,
            preferEzfb: appliedPoRowToEzfb);

        var legacySync = await _legacyTransactionSync.SyncTransactionByActivityIdAsync(
            instance.WorkflowId,
            instance.Id,
            instance.ReferenceNumber,
            targetDefinitionStep,
            orderedSteps,
            request.ActivityId.Trim(),
            userId,
            request.ActivityUserId,
            request.Review,
            mailboxForm,
            cancellationToken,
            endWorkflow: request.EndWorkflow,
            overrideNextStep: overrideNextStep,
            overrideNextAssigneeUserId: request.NextAssigneeUserId);

        // Assignee (verify/sign, approve, or Forward) must see this workflow in the menu.
        if (legacySync.NextActivityUserId is Guid assignedUserId && assignedUserId != Guid.Empty)
        {
            await _workflowSecurity.EnsureUserWorkflowAccessAsync(
                instance.WorkflowId,
                assignedUserId,
                userId,
                cancellationToken);
        }

        WorkflowStep? nextDefinitionStep = null;
        // True when the ticket goes back to a step it already went through: that visit gets its own agent run.
        var nextStepRevisited = false;
        var workflowCompleted = legacySync.WorkflowCompleted;
        WorkflowPdfGenerationResult? generatedPdf = null;

        if (legacySync.Status == LegacyTransactionSyncStatus.Forwarded)
        {
            // Reassign only — do not complete the step or route to END.
            if (legacySync.NextActivityUserId is Guid forwardedTo && forwardedTo != Guid.Empty)
                instance.Reassign(forwardedTo);
            await _repository.UpdateInstanceAsync(instance, cancellationToken);
            await _unitOfWork.SaveChangesAsync(cancellationToken);
        }
        else if (legacySync.Status == LegacyTransactionSyncStatus.ReviewUpdated)
        {
            // PDF is created only by the Document Generate Agent. Leaving Manual User
            // (or any other step) into that agent must not generate a PDF here.
            var upcomingStep = overrideNextStep ?? WorkflowStepActionsHelper.ResolveNextStepByReview(
                targetDefinitionStep, request.Review, orderedSteps);
            var routesToDocumentAgent = upcomingStep != null
                && FtlAgentStepDetector.IsDocumentGenerateAgent(upcomingStep);
            if (!request.IsReinitiate
                && !FtlAgentStepDetector.IsDocumentGenerateAgent(targetDefinitionStep)
                && !routesToDocumentAgent)
            {
                generatedPdf = await _pdfGeneration.TryGenerateOnStepCompleteAsync(
                    workflow,
                    instance,
                    targetDefinitionStep,
                    formId,
                    formEntryId,
                    userId,
                    legacySync.CurrentTransactionId,
                    cancellationToken,
                    submittedFormDataJson: request.SubmittedFormDataJson);
            }

            // Stage option "Convert attachments to PDF": Word attachments get a PDF copy as the
            // latest attachment. Best effort: a conversion problem never blocks the action.
            if (!request.IsReinitiate && _attachmentPdfConversion != null)
            {
                try
                {
                    await _attachmentPdfConversion.ConvertOnStepCompleteAsync(
                        instance.WorkflowId,
                        instance.Id,
                        targetDefinitionStep.ActivityId,
                        userId,
                        cancellationToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger.LogWarning(ex, "Attachment PDF conversion failed for instance {InstanceId}.", instance.Id);
                }
            }

            // PDF is archived after the first mailbox sync — re-sync so itemId / FILE binds appear.
            if (generatedPdf != null)
            {
                if (legacySync.CurrentTransactionId is > 0)
                {
                    await _mailboxSync.SyncTransactionRowAsync(
                        instance.WorkflowId,
                        legacySync.CurrentTransactionId.Value,
                        cancellationToken);
                }

                if (legacySync.NextTransactionId is > 0)
                {
                    await _mailboxSync.SyncTransactionRowAsync(
                        instance.WorkflowId,
                        legacySync.NextTransactionId.Value,
                        cancellationToken);
                }

                if (workflowCompleted)
                {
                    await _mailboxSync.SyncInstanceEndTransactionsAsync(
                        instance.WorkflowId,
                        instance.Id,
                        cancellationToken);
                }
            }

            nextDefinitionStep = overrideNextStep
                ?? WorkflowStepActionsHelper.ResolveNextStepByReview(
                    targetDefinitionStep, request.Review, orderedSteps)
                ?? orderedSteps
                    .Where(s => s.Order > targetDefinitionStep.Order)
                    .OrderBy(s => s.Order)
                    .FirstOrDefault();

            WorkflowStepTransitionHelper.CompleteStepInstance(instance, targetDefinitionStep.Id, userId);
            if (nextDefinitionStep != null && !workflowCompleted)
            {
                nextStepRevisited = WorkflowStepTransitionHelper.StartStepInstance(instance, nextDefinitionStep.Id);
                if (legacySync.NextActivityUserId is Guid nextAssignee && nextAssignee != Guid.Empty)
                    instance.Reassign(nextAssignee);
            }
            else
            {
                instance.Complete(userId);
                workflowCompleted = true;
            }

            await _repository.UpdateInstanceAsync(instance, cancellationToken);
            await _unitOfWork.SaveChangesAsync(cancellationToken);

            if (isApAgentStep && routesByAction && request.ApAgent != null)
            {
                await _apAgentMoveNext.AfterApAgentApproveAsync(
                    instance.WorkflowId,
                    instance.Id,
                    targetDefinitionStep,
                    instance.TenantId,
                    userId,
                    request.ApAgent,
                    legacySync.CurrentTransactionId,
                    cancellationToken);
            }
        }
        else if (workflowCompleted)
        {
            WorkflowStepTransitionHelper.CompleteStepInstance(instance, targetDefinitionStep.Id, userId);
            instance.Complete(userId);
            await _repository.UpdateInstanceAsync(instance, cancellationToken);
            await _unitOfWork.SaveChangesAsync(cancellationToken);
        }

        var message = legacySync.Status switch
        {
            LegacyTransactionSyncStatus.StepInserted when workflowCompleted =>
                "END stage inserted; workflow completed.",
            LegacyTransactionSyncStatus.StepInserted => $"Step {targetDefinitionStep.Order} inserted in transaction table.",
            LegacyTransactionSyncStatus.StepAlreadyThere => "Step is already there.",
            LegacyTransactionSyncStatus.ReviewAlreadyUpdated => "Review is already updated.",
            LegacyTransactionSyncStatus.Forwarded =>
                "Forwarded to user; step remains open.",
            LegacyTransactionSyncStatus.ReviewUpdated when workflowCompleted =>
                "Review updated; workflow completed.",
            LegacyTransactionSyncStatus.ReviewUpdated when legacySync.NextTransactionId.HasValue =>
                "Review updated and next step inserted.",
            LegacyTransactionSyncStatus.ReviewUpdated =>
                "Review updated.",
            _ => "OK"
        };

        // Skip v5 proceed echoes like "2MH_xxx: Matched" — those belong on review, not comments.
        if (WorkflowCommentHelper.ShouldSaveMoveComment(request.Comments, request.KeepComment))
        {
            var stepInstanceId = WorkflowStepTransitionHelper.FindStepInstance(instance, targetDefinitionStep.Id)?.Id;
            await _dynamicTableRepository.AddCommentAsync(
                instance.WorkflowId,
                instance.Id,
                request.Comments.Trim(),
                request.CommentCreatedBy ?? userId,
                stepInstanceId,
                request.CommentAuthorName,
                cancellationToken: cancellationToken);
        }

        var isCompleted = workflowCompleted || instance.Status == WorkflowInstanceStatus.Completed;
        int? legacyNextTransactionId = isCompleted ? 0 : legacySync.NextTransactionId;
        Guid? legacyNextTransactionGuid = isCompleted ? null : legacySync.NextTransactionGuid;

        // Refresh mailbox formData after any later form writes (user formData / PDF FILE binds / comments).
        await PropagateMailboxFormDataAsync(
            request,
            instance,
            formId,
            formEntryId,
            preferEzfb: appliedPoRowToEzfb || generatedPdf != null,
            cancellationToken);

        // On completion, do not surface END/"Workflow Success" as a move-to next step.
        var notifyNextStep = isCompleted ? null : nextDefinitionStep;
        var displayStep = isCompleted ? targetDefinitionStep : (nextDefinitionStep ?? targetDefinitionStep);
        var displayStepInstance = WorkflowStepTransitionHelper.FindStepInstance(instance, displayStep.Id);
        var resultMessage = isCompleted ? "Workflow completed." : message;

        await NotifyMoveAsync(
            workflow,
            instance,
            request.Review,
            targetDefinitionStep,
            notifyNextStep,
            submittedModifiedByUserId: userId,
            receivedCreatedByUserId: isCompleted ? userId : (legacySync.NextCreatedByUserId ?? userId),
            cancellationToken,
            currentTransactionId: legacySync.CurrentTransactionId,
            nextTransactionId: isCompleted ? null : legacySync.NextTransactionId,
            workflowCompleted: isCompleted);

        // HANA invoices only: Paid when review is Paid, or when moving to / completing a Paid-named step.
        // Uses apAgent.connectorId (or PoMaster.masterConnectorId) → PO_INVOICE_MATCH.
        if (IsPaidReview(request.Review)
            || IsPaidStep(nextDefinitionStep)
            || (isCompleted && IsPaidStep(targetDefinitionStep)))
        {
            try
            {
                var workflowJson = await _workflowJsonStorage.GetWorkflowJsonAsync(
                    instance.WorkflowId,
                    cancellationToken);
                if (TryResolveHanaConnectorId(workflowJson, out var hanaConnectorId))
                {
                    await _hanaPurchaseOrders.TryMarkPaidByInstanceIdAsync(
                        hanaConnectorId,
                        instance.Id,
                        cancellationToken);
                }
            }
            catch
            {
                // Leave workflow move successful; HANA mark can be retried via match API.
            }
        }

        string? ftlJobId = null;
        if (!isCompleted && nextDefinitionStep != null)
        {
            // A step is the generic Agent step (stage type AGENT) or a legacy FTL step, never both: the legacy detectors also match
            // by step NAME ("Qualify Agent"), so an AGENT step with such a name must not start the legacy pipeline as well.
            ftlJobId = AgentStepDetector.IsAgentStep(nextDefinitionStep)
                ? await TryEnqueueAgentAsync(instance, workflow, nextDefinitionStep, userId, formId, nextStepRevisited, cancellationToken)
                : WorkflowFtpStep.IsFtpStep(nextDefinitionStep)
                    ? await TryEnqueueFtpStepAsync(instance, workflow, nextDefinitionStep, userId, formId, cancellationToken)
                    : WorkflowPromptAgentStep.IsPromptAgentStep(nextDefinitionStep)
                        ? await TryEnqueuePromptAgentStepAsync(instance, workflow, nextDefinitionStep, userId, formId, cancellationToken)
                    : WorkflowClassificationStep.IsClassificationStep(nextDefinitionStep)
                        ? await TryEnqueueClassificationStepAsync(instance, workflow, nextDefinitionStep, userId, formId, cancellationToken)
                    : await TryEnqueueFtlAgentAsync(instance, workflow, nextDefinitionStep, userId, formId, cancellationToken);
        }

        // Designer Data Integration: run for each activity node whose
        // settings.endSync.enabled is true — the step just completed, the
        // destination after Approve, and END when the workflow finishes.
        if (string.IsNullOrWhiteSpace(formId))
            formId = workflow.FormId;

        if (!string.IsNullOrWhiteSpace(formId))
        {
            var completedActivityId = FirstNonBlank(
                targetDefinitionStep.ActivityId,
                request.ActivityId);

            if (!request.IsReinitiate)
            {
                await TryEndSyncAsync(
                    instance.WorkflowId,
                    instance.Id,
                    completedActivityId,
                    targetDefinitionStep.Name,
                    formId,
                    formEntryId,
                    request.SubmittedFormDataJson,
                    request.FormDataFields,
                    request.FormLineItemsJson,
                    cancellationToken);
            }

            if (!isCompleted && nextDefinitionStep != null)
            {
                var nextActivityId = FirstNonBlank(nextDefinitionStep.ActivityId, nextDefinitionStep.Name);
                if (!string.Equals(
                        nextActivityId,
                        completedActivityId,
                        StringComparison.OrdinalIgnoreCase))
                {
                    await TryEndSyncAsync(
                        instance.WorkflowId,
                        instance.Id,
                        nextActivityId,
                        nextDefinitionStep.Name,
                        formId,
                        formEntryId,
                        request.SubmittedFormDataJson,
                        request.FormDataFields,
                        request.FormLineItemsJson,
                        cancellationToken);
                }
            }

            if (isCompleted)
            {
                var endStep = orderedSteps.FirstOrDefault(step =>
                    string.Equals(step.StageType, "END", StringComparison.OrdinalIgnoreCase));
                var endActivityId = FirstNonBlank(endStep?.ActivityId, endStep?.Name, "END");
                if (!string.Equals(
                        endActivityId,
                        completedActivityId,
                        StringComparison.OrdinalIgnoreCase))
                {
                    await TryEndSyncAsync(
                        instance.WorkflowId,
                        instance.Id,
                        endActivityId,
                        endStep?.Name,
                        formId,
                        formEntryId,
                        request.SubmittedFormDataJson,
                        request.FormDataFields,
                        request.FormLineItemsJson,
                        cancellationToken);
                }
            }
        }

        // Packaging requisition (Quantics, Amlion): on completion, sync the ticket form to the master form
        // via the Python form_sync chat intent (background job; never fails the move).
        if (isCompleted && QuanticsPackaging.IsThisWorkflow(instance.WorkflowId, instance.TenantId))
        {
            try
            {
                var syncJobId = await _quanticsFormSync.EnqueueAsync(
                    new QuanticsFormSyncJobArgs(
                        instance.TenantId,
                        userId,
                        instance.WorkflowId,
                        instance.Id,
                        formId,
                        formEntryId),
                    cancellationToken);
                _logger.LogInformation(
                    "Enqueued packaging form sync job {JobId} for completed instance {InstanceId}.",
                    syncJobId,
                    instance.Id);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Packaging form sync enqueue failed for instance {InstanceId}.", instance.Id);
            }
        }

        // A finished sub-process hands its newest files back to its parent while the parent is open.
        // Then the parent, waiting on its Workflow Connector step, moves on once all its children are done.
        if (isCompleted)
        {
            await _connectorRunner.SyncFilesToParentAsync(instance.Id, cancellationToken);
            await _connectorRunner.ResumeParentAsync(instance.Id, cancellationToken);
        }

        // Condition block: the API checks its rules and moves on by itself (SATISFIED / NOT SATISFIED),
        // after everything above has run for this move. Return where the ticket ended up.
        if (!isCompleted
            && nextDefinitionStep != null
            && WorkflowStepTransitionHelper.IsConditionStep(nextDefinitionStep))
        {
            var routed = await _conditionRouter.TryRouteAsync(
                instance.Id,
                request.ConditionDepth,
                cancellationToken);
            if (routed != null)
                return routed;
        }

        // Connector block: the API starts the connected workflow and links it as a sub-process. The
        // ticket waits on the connector until the child finishes (IWorkflowConnectorRunner.ResumeParentAsync).
        if (!isCompleted
            && nextDefinitionStep != null
            && WorkflowStepTransitionHelper.IsConnectorStep(nextDefinitionStep))
        {
            var ran = await _connectorRunner.TryRunAsync(
                instance.Id,
                request.ConditionDepth,
                cancellationToken);
            if (ran != null)
                return ran;
        }
        else if (!isCompleted && nextDefinitionStep != null)
        {
            // The edge also fans out to connector blocks (Start -> A, B, C); the ticket moved to a different
            // branch, so start those connected workflows here.
            await _connectorRunner.StartFanOutAsync(
                instance.Id,
                targetDefinitionStep,
                request.Review,
                nextDefinitionStep.Id,
                cancellationToken);
        }

        // AI insight for the next step owner (shown on their inbox item only; nothing is shown once the
        // workflow is completed). Generated in the background, never blocks or fails the move.
        if (!isCompleted)
            _insightQueue.Enqueue(new WorkflowInsightGenerateRequest(
                instance.TenantId,
                userId,
                instance.WorkflowId,
                instance.Id,
                WorkflowInsightTrigger.StepChange));

        return new MoveToNextStepCommandResult(
            true,
            resultMessage,
            isCompleted ? null : displayStepInstance?.Id,
            isCompleted ? null : displayStep.Name,
            isCompleted ? null : displayStep.Order,
            isCompleted,
            legacySync.WorkflowInstanceId,
            legacySync.CurrentTransactionId,
            legacyNextTransactionId,
            legacyNextTransactionGuid,
            GeneratedPdfAttachmentId: generatedPdf?.AttachmentId,
            GeneratedPdfFileName: generatedPdf?.FileName,
            GeneratedPdfInput: generatedPdf?.PythonRequest,
            ApAgentJobId: ftlJobId,
            ApAgentJobStatusUrl: string.IsNullOrWhiteSpace(ftlJobId) ? null : _ftlAgentJobClient.StatusUrl(ftlJobId));
    }

    /// <summary>
    /// Queues the generic Agent node when the ticket arrives on an AGENT step. A failed enqueue never undoes the move (same as FTL):
    /// the ticket waits on the step and the job/status row shows what happened. Returns the Hangfire job id so the UI can poll it.
    /// </summary>
    private async Task<string?> TryEnqueueAgentAsync(
        WorkflowInstance instance,
        Domain.Entities.Workflow workflow,
        WorkflowStep nextStep,
        Guid userId,
        string? formId,
        bool revisit,
        CancellationToken cancellationToken)
    {
        if (_agentJobClient == null || !AgentStepDetector.IsAgentStep(nextStep))
            return null;

        var activityId = AgentStepDetector.ActivityIdOf(nextStep);
        try
        {
            var jobId = await _agentJobClient.EnqueueAsync(
                new AgentJobArgs(
                    instance.TenantId,
                    userId,
                    instance.WorkflowId,
                    instance.Id,
                    activityId,
                    formId ?? workflow.FormId,
                    workflow.RepositoryId,
                    RunMarker: revisit ? Guid.NewGuid().ToString("N") : null),
                cancellationToken);
            _logger.LogInformation(
                "Enqueued Agent job {JobId} for instance {InstanceId} activity {ActivityId}.",
                jobId,
                instance.Id,
                activityId);
            return jobId;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex,
                "Agent enqueue failed for instance {InstanceId} activity {ActivityId}. The ticket was already moved.",
                instance.Id,
                activityId);
            return null;
        }
    }

    /// <summary>Queues the Prompt agent run when the ticket arrives on a Prompt agent step (stage type PROMPT_AGENT).</summary>
    private async Task<string?> TryEnqueuePromptAgentStepAsync(
        WorkflowInstance instance,
        Domain.Entities.Workflow workflow,
        WorkflowStep nextStep,
        Guid userId,
        string? formId,
        CancellationToken cancellationToken)
    {
        if (_promptAgentJobClient == null)
            return null;

        var activityId = AgentStepDetector.ActivityIdOf(nextStep);
        try
        {
            var jobId = await _promptAgentJobClient.EnqueueAsync(
                new WorkflowPromptAgentStepJobArgs(
                    instance.TenantId, userId, instance.WorkflowId, instance.Id, activityId, formId ?? workflow.FormId),
                cancellationToken);
            _logger.LogInformation(
                "Enqueued Prompt agent job {JobId} for instance {InstanceId} activity {ActivityId}.", jobId, instance.Id, activityId);
            return jobId;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex, "Prompt agent enqueue failed for instance {InstanceId} activity {ActivityId}. The ticket was already moved.",
                instance.Id, activityId);
            return null;
        }
    }

    /// <summary>Queues the run when the ticket arrives on a Classification step (stage type DOCUMENT_CLASSIFICATION).</summary>
    private async Task<string?> TryEnqueueClassificationStepAsync(
        WorkflowInstance instance,
        Domain.Entities.Workflow workflow,
        WorkflowStep nextStep,
        Guid userId,
        string? formId,
        CancellationToken cancellationToken)
    {
        if (_classificationJobClient == null)
            return null;

        var activityId = AgentStepDetector.ActivityIdOf(nextStep);
        try
        {
            return await _classificationJobClient.EnqueueAsync(
                new WorkflowClassificationStepJobArgs(
                    instance.TenantId, userId, instance.WorkflowId, instance.Id, activityId, formId ?? workflow.FormId),
                cancellationToken);
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex, "Classification enqueue failed for instance {InstanceId} activity {ActivityId}. The ticket was already moved.",
                instance.Id, activityId);
            return null;
        }
    }

    /// <summary>
    /// Queues the upload when the ticket arrives on an FTP step (stage type FTP_AGENT). MJB_US runs its own pipeline and is skipped.
    /// A failed enqueue never undoes the move: the ticket waits on the step.
    /// </summary>
    private async Task<string?> TryEnqueueFtpStepAsync(
        WorkflowInstance instance,
        Domain.Entities.Workflow workflow,
        WorkflowStep nextStep,
        Guid userId,
        string? formId,
        CancellationToken cancellationToken)
    {
        if (_ftpStepJobClient == null || MjbUsAgent.IsThisWorkflow(instance.WorkflowId, instance.TenantId))
            return null;

        var activityId = AgentStepDetector.ActivityIdOf(nextStep);
        try
        {
            var jobId = await _ftpStepJobClient.EnqueueAsync(
                new WorkflowFtpStepJobArgs(
                    instance.TenantId,
                    userId,
                    instance.WorkflowId,
                    instance.Id,
                    activityId,
                    formId ?? workflow.FormId),
                cancellationToken);
            _logger.LogInformation(
                "Enqueued FTP step job {JobId} for instance {InstanceId} activity {ActivityId}.",
                jobId,
                instance.Id,
                activityId);
            return jobId;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex,
                "FTP step enqueue failed for instance {InstanceId} activity {ActivityId}. The ticket was already moved.",
                instance.Id,
                activityId);
            return null;
        }
    }

    private async Task<string?> TryEnqueueFtlAgentAsync(
        WorkflowInstance instance,
        Domain.Entities.Workflow workflow,
        WorkflowStep nextStep,
        Guid userId,
        string? formId,
        CancellationToken cancellationToken)
    {
        var mode = FtlAgentStepDetector.HangfireMode(nextStep);
        if (mode == null)
            return null;

        if (mode == FtlAgentStepDetector.Qualifier)
        {
            var existingJobId = await _apAgentJobProgress.GetLatestActiveJobIdForInstanceAsync(
                instance.Id,
                cancellationToken);
            if (!string.IsNullOrWhiteSpace(existingJobId))
            {
                _logger.LogInformation(
                    "FTL qualifier job {JobId} already active for instance {InstanceId}; move-next returns that job.",
                    existingJobId,
                    instance.Id);
                return existingJobId;
            }
        }

        var activityId = !string.IsNullOrWhiteSpace(nextStep.ActivityId)
            ? nextStep.ActivityId!
            : nextStep.Id.ToString("D");
        try
        {
            var jobId = await _ftlAgentJobClient.EnqueueAsync(
                new FtlAgentJobArgs(
                    instance.TenantId,
                    userId,
                    instance.WorkflowId,
                    instance.Id,
                    activityId,
                    mode,
                    workflow.RepositoryId,
                    formId ?? workflow.FormId),
                cancellationToken);
            _logger.LogInformation(
                "Enqueued FTL {Mode} job {JobId} for instance {InstanceId} activity {ActivityId}.",
                mode,
                jobId,
                instance.Id,
                activityId);
            return jobId;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex,
                "FTL {Mode} enqueue failed for instance {InstanceId}. The ticket was already moved.",
                mode,
                instance.Id);
            return null;
        }
    }

    private Task NotifyMoveAsync(
        Domain.Entities.Workflow workflow,
        WorkflowInstance instance,
        string? review,
        WorkflowStep currentStep,
        WorkflowStep? nextStep,
        Guid submittedModifiedByUserId,
        Guid? receivedCreatedByUserId,
        CancellationToken cancellationToken,
        int? currentTransactionId = null,
        int? nextTransactionId = null,
        bool workflowCompleted = false)
        => _moveNotifications.TryInsertMoveNotificationsAsync(
            new WorkflowMoveNotificationContext(
                instance.WorkflowId,
                instance.Id,
                workflow.Name,
                review,
                currentStep.Name,
                currentStep.StageType,
                nextStep?.Name,
                nextStep?.StageType,
                submittedModifiedByUserId,
                receivedCreatedByUserId,
                instance.ReferenceNumber,
                currentTransactionId,
                nextTransactionId,
                WorkflowCompleted: workflowCompleted,
                InitiatorUserId: instance.StartedBy == Guid.Empty ? null : instance.StartedBy),
            cancellationToken);

    private static string? FirstNonBlank(params string?[] values)
    {
        foreach (var value in values)
        {
            if (!string.IsNullOrWhiteSpace(value))
                return value.Trim();
        }

        return null;
    }

    internal static WorkflowStep? ResolveStepByActivityId(IReadOnlyList<WorkflowStep> orderedSteps, string activityId)
    {
        var id = activityId.Trim();
        return orderedSteps.FirstOrDefault(s =>
            (!string.IsNullOrWhiteSpace(s.ActivityId) &&
             string.Equals(s.ActivityId, id, StringComparison.OrdinalIgnoreCase))
            || string.Equals(s.Id.ToString("D"), id, StringComparison.OrdinalIgnoreCase)
            || string.Equals(s.Id.ToString("N"), id, StringComparison.OrdinalIgnoreCase));
    }

    private static bool IsPaidStep(WorkflowStep? step) =>
        !string.IsNullOrWhiteSpace(step?.Name)
        && step!.Name.Contains("paid", StringComparison.OrdinalIgnoreCase);

    private static bool IsPaidReview(string? review) =>
        !string.IsNullOrWhiteSpace(review)
        && review.Trim().Contains("paid", StringComparison.OrdinalIgnoreCase);

    private static bool IsForwardReview(string? review) =>
        string.Equals(review?.Trim(), "Forward", StringComparison.OrdinalIgnoreCase);

    private static bool TryResolveHanaConnectorId(string? workflowJson, out Guid connectorId)
    {
        if (WorkflowApAgentJson.TryReadConnectorId(workflowJson, out connectorId))
            return true;

        if (WorkflowPoMasterJson.TryRead(workflowJson, out _, out var masterConnectorId, out _)
            && masterConnectorId is { } mid
            && mid != Guid.Empty)
        {
            connectorId = mid;
            return true;
        }

        connectorId = Guid.Empty;
        return false;
    }

    private static Guid? ResolveFormEntryId(MoveToNextStepCommand request)
    {
        if (request.FormEntryId is { } fe && fe != Guid.Empty)
            return fe;
        if (request.ApAgent?.FormEntryId is { } afe && afe != Guid.Empty)
            return afe;
        if (request.ApAgent?.RepositoryItemId is { } itemId && itemId != Guid.Empty)
            return itemId;
        return null;
    }

    private static bool HasUserFormData(MoveToNextStepCommand request) =>
        !string.IsNullOrWhiteSpace(request.SubmittedFormDataJson)
        || request.FormDataFields is { Count: > 0 }
        || !string.IsNullOrWhiteSpace(request.FormLineItemsJson);

    private async Task<MailboxFormSnapshot?> BuildMailboxFormSnapshotAsync(
        MoveToNextStepCommand request,
        string? formId,
        Guid? formEntryId,
        CancellationToken cancellationToken,
        bool preferEzfb = false)
    {
        var resolvedFormId = !string.IsNullOrWhiteSpace(formId) ? formId : request.FormId;
        var resolvedEntryId = formEntryId is { } e && e != Guid.Empty
            ? formEntryId
            : ResolveFormEntryId(request);

        string? formDataJson = null;
        var hasEntry = !string.IsNullOrWhiteSpace(resolvedFormId)
            && resolvedEntryId is { } entry && entry != Guid.Empty;

        // A server move (FTP step, agent step) sends only the few fields it changed, and those are already saved
        // to ezfb above. Build the snapshot from the full saved row, so the ticket screen keeps every field.
        if (hasEntry
            && (preferEzfb || string.IsNullOrWhiteSpace(request.SubmittedFormDataJson)))
        {
            formDataJson = await _ezfbFormDataLoader.LoadFormDataJsonAsync(
                resolvedFormId!,
                resolvedEntryId!.Value,
                cancellationToken);
        }

        // Inbox/sent keep jsonId keys from the client payload. Ezfb stores Label/column names.
        if (string.IsNullOrWhiteSpace(formDataJson) && HasUserFormData(request))
        {
            formDataJson = MoveToNextStepFormDataComposer.ForMailbox(request.SubmittedFormDataJson)
                ?? MoveToNextStepFormDataComposer.FromParsedFields(
                    request.FormDataFields,
                    request.FormLineItemsJson);
        }

        if (string.IsNullOrWhiteSpace(formDataJson)
            && !string.IsNullOrWhiteSpace(resolvedFormId)
            && resolvedEntryId is { } resolved && resolved != Guid.Empty)
        {
            formDataJson = await _ezfbFormDataLoader.LoadFormDataJsonAsync(
                resolvedFormId,
                resolvedEntryId.Value,
                cancellationToken);
        }

        if (string.IsNullOrWhiteSpace(formDataJson))
            return null;

        return new MailboxFormSnapshot(resolvedFormId, resolvedEntryId, formDataJson);
    }

    private async Task PropagateMailboxFormDataAsync(
        MoveToNextStepCommand request,
        WorkflowInstance instance,
        string? formId,
        Guid? formEntryId,
        bool preferEzfb,
        CancellationToken cancellationToken)
    {
        var snapshot = await BuildMailboxFormSnapshotAsync(
            request,
            formId,
            formEntryId,
            cancellationToken,
            preferEzfb);
        if (snapshot == null)
            return;

        await _mailboxSync.PropagateInstanceFormDataAsync(
            instance.WorkflowId,
            instance.Id,
            snapshot,
            cancellationToken);
    }

    private Task TryEndSyncAsync(
        Guid workflowId,
        Guid instanceId,
        string? activityId,
        string? stepName,
        string? formId,
        Guid? formEntryId,
        string? submittedFormDataJson,
        IReadOnlyDictionary<string, string>? formDataFields,
        string? formLineItemsJson,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(activityId) || string.IsNullOrWhiteSpace(formId))
            return Task.CompletedTask;

        return _endSync.TrySyncOnStepCompleteAsync(
            workflowId,
            instanceId,
            activityId,
            formId,
            formEntryId,
            submittedFormDataJson,
            formDataFields,
            cancellationToken,
            stepName,
            formLineItemsJson);
    }

}
