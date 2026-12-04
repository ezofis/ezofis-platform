using MediatR;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

/// <summary>Move-next by activityId; optional review completes the step and opens the next.</summary>
public record MoveToNextStepCommand(
    Guid WorkflowInstanceId,
    string ActivityId,
    string? Review = null,
    string? Comments = null,
    Guid? ActivityUserId = null,
    MoveToNextStepApAgentPayload? ApAgent = null,
    string? FormId = null,
    Guid? FormEntryId = null,
    IReadOnlyDictionary<string, string>? FormDataFields = null,
    string? FormLineItemsJson = null,
    string? SubmittedFormDataJson = null,
    bool EndWorkflow = false,
    /// <summary>Optional author for the move comment only (e.g. the Pilot/agent user).
    /// Step transition still uses <see cref="ActivityUserId"/>.</summary>
    Guid? CommentCreatedBy = null,
    string? CommentAuthorName = null,
    /// <summary>Internal: move to this activity instead of the ProceedAction target (SLA "Escalate to Stage").
    /// Not bound from the public API.</summary>
    string? TargetActivityId = null,
    /// <summary>Internal: conditions already routed in this chain by <see cref="IWorkflowConditionRouter"/>.
    /// Not bound from the public API.</summary>
    int ConditionDepth = 0,
    /// <summary>Internal: a finished request going back through the workflow. Work already done on the
    /// End block (PDF, data sync) is not repeated. Not bound from the public API.</summary>
    bool IsReinitiate = false,
    /// <summary>Internal: who gets the next step, instead of working it out from the step.
    /// Not bound from the public API.</summary>
    Guid? NextAssigneeUserId = null,
    /// <summary>Internal: always save <see cref="Comments"/> in the comment thread, even when it looks like an automatic
    /// v5 rule echo (<c>ruleId: Matched</c>). Set by a generic Agent step that writes the AP result. Not bound from the public API.</summary>
    bool KeepComment = false
) : IRequest<MoveToNextStepCommandResult>;

public record MoveToNextStepCommandResult(
    bool Success,
    string Message,
    Guid? NextStepInstanceId,
    string? NextStepName,
    int? NextStepOrder,
    bool WorkflowCompleted,
    Guid? LegacyWorkflowInstanceId = null,
    int? LegacyCompletedTransactionId = null,
    int? LegacyNextTransactionId = null,
    Guid? LegacyNextTransactionGuid = null,
    Guid? GeneratedPdfAttachmentId = null,
    string? GeneratedPdfFileName = null,
    /// <summary>Python PDF request input (formData / fileName / metadata / templateJson) for cross-check.</summary>
    WorkflowPdfPythonRequestDto? GeneratedPdfInput = null,
    /// <summary>Hangfire job id when the next step is qualify, quote, or document generate. Frontend polls this like AP Agent.</summary>
    string? ApAgentJobId = null,
    /// <summary>Status URL for <see cref="ApAgentJobId"/> when ApAgent:ApiBaseUrl is configured.</summary>
    string? ApAgentJobStatusUrl = null
);
