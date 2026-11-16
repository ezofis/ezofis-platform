using MediatR;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Application.Workflows.Commands.ReinitiateWorkflow;

/// <summary>
/// Whether the current user may re-initiate a finished request from this End block. Drives the
/// Re-initiate button on the request view; the re-initiate command checks the same rule.
/// </summary>
public record GetReinitiateEligibilityQuery(Guid WorkflowInstanceId, string ActivityId)
    : IRequest<ReinitiateEligibilityResult>;

public sealed record ReinitiateEligibilityResult(bool CanReinitiate, string? Reason = null);

public sealed class GetReinitiateEligibilityQueryHandler
    : IRequestHandler<GetReinitiateEligibilityQuery, ReinitiateEligibilityResult>
{
    private readonly IWorkflowRepository _repository;
    private readonly IWorkflowJsonStorageService _workflowJsonStorage;
    private readonly ICurrentUserProvider _currentUserProvider;
    private readonly IWorkflowStageActorService _stageActors;

    public GetReinitiateEligibilityQueryHandler(
        IWorkflowRepository repository,
        IWorkflowJsonStorageService workflowJsonStorage,
        ICurrentUserProvider currentUserProvider,
        IWorkflowStageActorService stageActors)
    {
        _repository = repository;
        _workflowJsonStorage = workflowJsonStorage;
        _currentUserProvider = currentUserProvider;
        _stageActors = stageActors;
    }

    public async Task<ReinitiateEligibilityResult> Handle(
        GetReinitiateEligibilityQuery request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.ActivityId))
            return new ReinitiateEligibilityResult(false, "activityId is required.");

        var userId = _currentUserProvider.GetUserId();
        if (userId is not Guid currentUser || currentUser == Guid.Empty)
            return new ReinitiateEligibilityResult(false, "User context is required.");

        var instance = await _repository.GetInstanceByIdAsync(request.WorkflowInstanceId, cancellationToken);
        if (instance == null)
            return new ReinitiateEligibilityResult(false, "Workflow instance not found.");
        if (instance.Status != WorkflowInstanceStatus.Completed)
            return new ReinitiateEligibilityResult(false, "Only a completed request can be re-initiated.");

        var workflow = await _repository.GetByIdWithStepsAsync(instance.WorkflowId, cancellationToken);
        if (workflow == null || workflow.IsDeleted)
            return new ReinitiateEligibilityResult(false, "Workflow not found.");

        var orderedSteps = workflow.Steps.OrderBy(s => s.Order).ToList();
        var endStep = MoveToNextStepCommandHandler.ResolveStepByActivityId(orderedSteps, request.ActivityId);
        if (endStep == null || !ReinitiateAccess.IsEnd(endStep))
            return new ReinitiateEligibilityResult(false, "A request can only be re-initiated from an End block.");

        var workflowJson = await _workflowJsonStorage.GetWorkflowJsonAsync(instance.WorkflowId, cancellationToken);
        var settings = WorkflowReprocessSettings.Read(workflowJson, endStep.ActivityId ?? request.ActivityId);
        if (!settings.Enabled)
            return new ReinitiateEligibilityResult(false, "Re-initiate is not turned on for this workflow.");

        var refusal = await ReinitiateAccess.CheckUserAsync(
            _stageActors, instance, settings, currentUser, cancellationToken);
        return new ReinitiateEligibilityResult(refusal == null, refusal);
    }
}

/// <summary>The End block's "Show Re-initiate To" rule.</summary>
public static class ReinitiateAccess
{
    public const string NotAllowedMessage =
        "You can't re-initiate this request: only users involved in the stages set on the End block can.";

    /// <summary>Null when the user may re-initiate; otherwise why not.</summary>
    public static async Task<string?> CheckUserAsync(
        IWorkflowStageActorService stageActors,
        WorkflowInstance instance,
        WorkflowReprocessSettings settings,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var involved = await stageActors.ListInvolvedActivityIdsAsync(
            instance.WorkflowId, instance.Id, userId, cancellationToken);
        return IsAllowed(settings, involved) ? null : NotAllowedMessage;
    }

    /// <summary>
    /// <c>all</c>: the user was involved in any stage of the request (raised it, was assigned to a stage
    /// directly or through a group, or actioned one). <c>stages</c>: the same, limited to the chosen stages
    /// (none chosen = nobody).
    /// </summary>
    public static bool IsAllowed(WorkflowReprocessSettings settings, IReadOnlyCollection<string> involvedActivityIds)
    {
        if (involvedActivityIds.Count == 0)
            return false;
        if (!settings.OnlySelectedStages)
            return true;
        return settings.StageIds.Any(stageId =>
            involvedActivityIds.Contains(stageId, StringComparer.OrdinalIgnoreCase));
    }

    public static bool IsEnd(WorkflowStep step) =>
        string.Equals(step.StageType?.Trim(), "END", StringComparison.OrdinalIgnoreCase);
}
