using Npgsql;
using NpgsqlTypes;
using Microsoft.Extensions.Logging;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// move-next transaction rules:
/// - review empty/null: insert step row if missing; if exists return StepAlreadyThere
/// - review Forward (+ activityUserId): reassign open step to that user; do not complete or route
/// - other review: update review on existing open row; if review already set return ReviewAlreadyUpdated;
///   on successful review update insert next step row (review null, actionStatus 0)
/// </summary>
public sealed class WorkflowLegacyTransactionSyncService : IWorkflowLegacyTransactionSyncService
{
    private const int ActionStatusOpen = 0;
    private const int ActionStatusCompleted = 1;
    private const string EndStageType = "END";
    private const int LegacyFlowStatusRunning = 0;
    private const int LegacyFlowStatusCompleted = 1;

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowTableCreator _tableCreator;
    private readonly WorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IRepositoryItemShareService _itemShares;
    private readonly IWorkflowDelegationService _delegations;
    private readonly WorkflowDelegationMailService _delegationMail;
    private readonly ILogger<WorkflowLegacyTransactionSyncService> _logger;
    private readonly WorkflowDynamicAssigneeService? _dynamicAssignees;

    public WorkflowLegacyTransactionSyncService(
        ITenantContext tenantContext,
        IWorkflowTableCreator tableCreator,
        WorkflowLegacyMailboxSyncService mailboxSync,
        IRepositoryItemShareService itemShares,
        IWorkflowDelegationService delegations,
        WorkflowDelegationMailService delegationMail,
        ILogger<WorkflowLegacyTransactionSyncService> logger,
        WorkflowDynamicAssigneeService? dynamicAssignees = null)
    {
        _dynamicAssignees = dynamicAssignees;
        _tenantContext = tenantContext;
        _tableCreator = tableCreator;
        _mailboxSync = mailboxSync;
        _itemShares = itemShares;
        _delegations = delegations;
        _delegationMail = delegationMail;
        _logger = logger;
    }

    public async Task<int?> GetLegacyProcessFlowStatusAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        string? referenceNumber,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;

        var suffix = workflowId.ToString("N")[..8];
        var instancesTable = $"workflow.workflow_instances_{suffix}";

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var sql = $"SELECT status FROM {instancesTable} WHERE id = @WorkflowInstanceId LIMIT 1;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        var result = await cmd.ExecuteScalarAsync(cancellationToken);
        if (result == null || result == DBNull.Value)
            return null;

        var status = Convert.ToInt32(result);
        return status == (int)WorkflowInstanceStatus.Completed
            ? LegacyFlowStatusCompleted
            : LegacyFlowStatusRunning;
    }

    public async Task<WorkflowLegacyTransactionSyncResult> SyncTransactionByActivityIdAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        string? referenceNumber,
        WorkflowStep targetStep,
        IReadOnlyList<WorkflowStep> orderedSteps,
        string activityId,
        Guid userId,
        Guid? activityUserId,
        string? review,
        MailboxFormSnapshot? mailboxForm = null,
        CancellationToken cancellationToken = default,
        bool endWorkflow = false,
        WorkflowStep? overrideNextStep = null,
        Guid? overrideNextAssigneeUserId = null)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var suffix = workflowId.ToString("N")[..8];
        var transactionTable = $"workflow.transaction_{suffix}";
        var instancesTable = $"workflow.workflow_instances_{suffix}";
        var txActivityId = ResolveTransactionActivityId(targetStep, activityId);
        var resolvedActivityUserId = activityUserId ?? targetStep.AssignedToUserId ?? userId;
        var hasReview = !string.IsNullOrWhiteSpace(review);

        // Workflow delegation: when the resolved assignee is away and has an active delegation
        // covering this workflow/stage with "redirect new requests" on, route to the delegate
        // instead. Caller-supplied activityUserId (explicit reassignment) is never overridden.
        var currentStepAssignee = resolvedActivityUserId;
        if (activityUserId is null)
        {
            resolvedActivityUserId = await RedirectToDelegateAsync(
                workflowId, txActivityId, resolvedActivityUserId, cancellationToken);
        }

        await _tableCreator.EnsureLegacyTransactionTableAsync(workflowId, connectionString, cancellationToken);
        await _tableCreator.EnsureLegacyMailboxTablesAsync(workflowId, connectionString, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var existingRow = await FindTransactionRowForStepAsync(
            connection, transactionTable, workflowInstanceId, targetStep, txActivityId, cancellationToken);

        if (hasReview)
        {
            if (existingRow == null)
            {
                _logger.LogInformation(
                    "No transaction row for activityId {ActivityId}; inserting open row before applying review",
                    txActivityId);
                await InsertOpenTransactionForDefinitionStepAsync(
                    connection,
                    transactionTable,
                    workflowInstanceId,
                    targetStep,
                    txActivityId,
                    resolvedActivityUserId,
                    userId,
                    ruleId: null,
                    cancellationToken);
                existingRow = await FindTransactionRowForStepAsync(
                    connection, transactionTable, workflowInstanceId, targetStep, txActivityId, cancellationToken)
                    ?? throw new InvalidOperationException(
                        $"Failed to create transaction row for activityId '{activityId}'.");
            }

            if (!string.IsNullOrWhiteSpace(existingRow.Review))
            {
                var openNextId = await FindOpenNextTransactionIdAsync(
                    connection, transactionTable, workflowInstanceId, existingRow.Id, cancellationToken);
                if (openNextId is > 0)
                {
                    await _mailboxSync.SyncTransactionRowAsync(
                        workflowId, existingRow.Id, connection, mailboxForm, cancellationToken);
                    await _mailboxSync.SyncTransactionRowAsync(
                        workflowId, openNextId.Value, connection, mailboxForm, cancellationToken);
                }

                return new WorkflowLegacyTransactionSyncResult(
                    LegacyTransactionSyncStatus.ReviewAlreadyUpdated,
                    workflowInstanceId,
                    existingRow.Id,
                    openNextId,
                    null,
                    WorkflowCompleted: false);
            }

            // Forward = reassign current open step (not a designer ProceedAction).
            if (IsForwardReview(review))
            {
                if (activityUserId is not Guid forwardTo || forwardTo == Guid.Empty)
                    throw new InvalidOperationException(
                        "Forward requires activityUserId (target tenant user guid).");

                // An SLA escalation runs as the SLA system user. It is recorded as coming from the person who
                // had the request: they keep it on Sent (and Completed at the end), and the history keeps them.
                // The person who had it: the step's assignee, else the first of the step's users (a "Users"
                // stage keeps its people in user_ids).
                var isSlaEscalation = userId == WorkflowSlaBackgroundService.SystemUserId;
                var forwardedFrom = userId;
                if (isSlaEscalation)
                {
                    var previousAssignee = existingRow.ActivityUserId is Guid au
                        && au != Guid.Empty
                        && au != WorkflowSlaBackgroundService.SystemUserId
                        && au != forwardTo
                            ? au
                            : await FirstStepUserAsync(connection, transactionTable, existingRow.Id, forwardTo, cancellationToken);
                    if (previousAssignee is Guid from)
                        forwardedFrom = from;
                }

                // Closed Forward marker so history shows each reassignment; open step stays open.
                await InsertForwardHistoryTransactionAsync(
                    connection,
                    transactionTable,
                    workflowInstanceId,
                    targetStep,
                    txActivityId,
                    forwardTo,
                    forwardedFrom,
                    isSlaEscalation ? userId : forwardedFrom,
                    cancellationToken);

                await ReassignOpenTransactionAsync(
                    connection,
                    transactionTable,
                    existingRow.Id,
                    forwardTo,
                    forwardedFrom,
                    cancellationToken);

                await WorkflowLegacyMailboxSyncService.ReplaceDynamicUserAsync(
                    connection, transactionTable, existingRow.Id, userId, existingRow.ActivityUserId, forwardTo, cancellationToken);

                // Recipient: Inbox + Submit. Forwarder: Sent (visible until completed).
                await _mailboxSync.SyncTransactionRowAsync(
                    workflowId,
                    existingRow.Id,
                    connection,
                    mailboxForm,
                    cancellationToken,
                    inboxAction: 1,
                    ownerMailboxCopy: MailboxOwnerCopyKind.Sent);

                _logger.LogInformation(
                    "Forwarded open activity {ActivityId} transaction {TransactionId} to user {AssigneeUserId}",
                    txActivityId,
                    existingRow.Id,
                    forwardTo);

                return new WorkflowLegacyTransactionSyncResult(
                    LegacyTransactionSyncStatus.Forwarded,
                    workflowInstanceId,
                    existingRow.Id,
                    null,
                    null,
                    WorkflowCompleted: false,
                    NextActivityUserId: forwardTo,
                    NextCreatedByUserId: userId);
            }

            // Dynamic User: work out the next stage's people BEFORE this step closes. A bad value must leave the
            // request where it is, so the person can correct it and act again (a closed step could not be retried).
            var nextDynamicUsers = await ResolveNextDynamicUsersAsync(
                connection,
                transactionTable,
                workflowId,
                workflowInstanceId,
                targetStep,
                orderedSteps,
                review,
                endWorkflow,
                overrideNextStep,
                overrideNextAssigneeUserId,
                mailboxForm,
                userId,
                cancellationToken);

            var currentDynamicUsers = await WorkflowLegacyMailboxSyncService.ListDynamicUserIdsAsync(
                connection, transactionTable, existingRow.Id, cancellationToken);
            var actedByUserId = targetStep.GetApproverIds().Any(id => id == userId)
                || targetStep.IsForAllUsers()
                || currentDynamicUsers?.Contains(userId) == true
                ? userId
                : resolvedActivityUserId;
            await UpdateReviewAsync(
                connection,
                transactionTable,
                existingRow.Id,
                targetStep,
                txActivityId,
                review!.Trim(),
                actedByUserId,
                userId,
                WorkflowStepActionsHelper.FindMatchingAction(targetStep, review)?.Id,
                cancellationToken);

            await _mailboxSync.SyncTransactionRowAsync(
                workflowId, existingRow.Id, connection, mailboxForm, cancellationToken);

            // If this step had been routed to a delegate, tell the original assignee what was done.
            await _delegationMail.NotifyActionAsync(
                connection, workflowId, workflowInstanceId, existingRow.Id, review!.Trim(), userId, cancellationToken);

            int? nextTransactionId = null;
            Guid? nextTransactionGuid = null;
            var workflowCompleted = false;

            if (IsEndReview(review) || endWorkflow)
            {
                if (endWorkflow && !IsEndReview(review))
                {
                    var endRule = WorkflowStepActionsHelper.FindMatchingAction(targetStep, review);
                    if (endRule == null && WorkflowStepActionsHelper.ParseActions(targetStep.ActionsJson).Count > 0)
                    {
                        throw new InvalidOperationException(
                            $"Review '{review?.Trim()}' is not a valid ProceedAction for activity '{txActivityId}'.");
                    }
                }

                await CompleteAndNotifyAsync(connection, workflowId, instancesTable, workflowInstanceId, userId, cancellationToken);
                await _mailboxSync.SyncInstanceEndTransactionsAsync(
                    workflowId, workflowInstanceId, connection, mailboxForm, cancellationToken);

                return new WorkflowLegacyTransactionSyncResult(
                    LegacyTransactionSyncStatus.ReviewUpdated,
                    workflowInstanceId,
                    existingRow.Id,
                    null,
                    null,
                    WorkflowCompleted: true);
            }

            WorkflowStep? nextStep;
            var matchedRule = overrideNextStep == null
                ? WorkflowStepActionsHelper.FindMatchingAction(targetStep, review)
                : null;
            if (overrideNextStep != null)
            {
                nextStep = overrideNextStep;
                _logger.LogInformation(
                    "Routing review '{Review}' from activity {FromActivityId} to explicit step {ToStep} (order {Order})",
                    review?.Trim(),
                    txActivityId,
                    overrideNextStep.Name,
                    overrideNextStep.Order);
            }
            else if (matchedRule != null)
            {
                nextStep = WorkflowStepActionsHelper.ResolveNextStepByReview(targetStep, review, orderedSteps);
                if (nextStep == null)
                    throw new InvalidOperationException(
                        $"Rule '{matchedRule.Id}' targets block '{matchedRule.ToBlockId}' which is not defined in workflow steps.");
            }
            else if (WorkflowStepActionsHelper.ParseActions(targetStep.ActionsJson).Count > 0)
            {
                throw new InvalidOperationException(
                    $"Review '{review?.Trim()}' is not a valid ProceedAction for activity '{txActivityId}'.");
            }
            else
            {
                nextStep = orderedSteps
                    .Where(s => s.Order > targetStep.Order)
                    .OrderBy(s => s.Order)
                    .FirstOrDefault();
            }

            if (nextStep != null && matchedRule != null)
            {
                _logger.LogInformation(
                    "Routing review '{Review}' from activity {FromActivityId} via rule {RuleId} to block {ToBlockId} (step order {Order})",
                    review?.Trim(),
                    txActivityId,
                    matchedRule.Id,
                    matchedRule.ToBlockId,
                    nextStep.Order);
            }

            if (nextStep != null)
            {
                var nextTxActivityId = ResolveTransactionActivityId(nextStep, nextStep.ActivityId ?? nextStep.Id.ToString("D"));
                var nextExists = await FindTransactionRowForStepAsync(
                    connection, transactionTable, workflowInstanceId, nextStep, nextTxActivityId, cancellationToken);

                // A closed row is an earlier pass through this step (the request was sent back):
                // the step runs again on a new row. An open row is a retry of this same move.
                if (nextExists == null || !string.IsNullOrWhiteSpace(nextExists.Review))
                {
                    var (nextActivityUserId, nextCreatedByUserId) = overrideNextAssigneeUserId is Guid chosenAssignee
                        ? (chosenAssignee, userId)
                        : nextDynamicUsers is { Count: > 0 }
                            ? (nextDynamicUsers[0], userId)
                            : await ResolveNextStepAssigneeAsync(
                                connection,
                                workflowInstanceId,
                                nextStep,
                                resolvedActivityUserId,
                                userId,
                                mailboxForm,
                                cancellationToken);

                    // The next step's own assignee may be away: route it to their active delegate.
                    // (The check above only covers the current step's assignee.)
                    var nextStepAssignee = nextActivityUserId;
                    nextActivityUserId = await RedirectToDelegateAsync(
                        workflowId, nextTxActivityId, nextActivityUserId, cancellationToken);

                    (nextTransactionId, nextTransactionGuid) = await InsertOpenTransactionForDefinitionStepAsync(
                        connection,
                        transactionTable,
                        workflowInstanceId,
                        nextStep,
                        nextTxActivityId,
                        nextActivityUserId,
                        nextCreatedByUserId,
                        matchedRule?.Id,
                        cancellationToken);

                    if (nextDynamicUsers is { Count: > 0 })
                    {
                        await WorkflowLegacyMailboxSyncService.SetDynamicUserIdsAsync(
                            connection,
                            transactionTable,
                            nextTransactionId.Value,
                            SwapDelegate(nextDynamicUsers, nextStepAssignee, nextActivityUserId),
                            cancellationToken);
                    }

                    if (nextActivityUserId != nextStepAssignee)
                    {
                        await _delegationMail.RecordRedirectAndNotifyAsync(
                            connection, workflowId, workflowInstanceId, nextTransactionId.Value, nextStep.Name,
                            nextStepAssignee, nextActivityUserId, cancellationToken);
                    }

                    await _mailboxSync.SyncTransactionRowAsync(
                        workflowId, nextTransactionId.Value, connection, mailboxForm, cancellationToken);

                    if (IsEndStage(nextStep))
                    {
                        await CompleteAndNotifyAsync(connection, workflowId, instancesTable, workflowInstanceId, userId, cancellationToken);
                        await _mailboxSync.SyncInstanceEndTransactionsAsync(
                            workflowId, workflowInstanceId, connection, mailboxForm, cancellationToken);
                        workflowCompleted = true;
                    }

                    _logger.LogInformation(
                        "Inserted next step transaction {TransactionId} order {Order} after review on {ActivityId} (assignee {AssigneeUserId})",
                        nextTransactionId, nextStep.Order, txActivityId, nextActivityUserId);

                    return new WorkflowLegacyTransactionSyncResult(
                        LegacyTransactionSyncStatus.ReviewUpdated,
                        workflowInstanceId,
                        existingRow.Id,
                        nextTransactionId,
                        nextTransactionGuid,
                        workflowCompleted,
                        nextActivityUserId,
                        nextCreatedByUserId);
                }

                // Next step already exists (retry / second sync). Still return it so start/submit
                // re-syncs sent for the actor and inbox for the receiver.
                nextTransactionId = nextExists.Id;
                nextTransactionGuid = await ResolveTransactionGuidAsync(
                    connection, transactionTable, nextExists.Id, cancellationToken);
                await _mailboxSync.SyncTransactionRowAsync(
                    workflowId, nextExists.Id, connection, mailboxForm, cancellationToken);

                return new WorkflowLegacyTransactionSyncResult(
                    LegacyTransactionSyncStatus.ReviewUpdated,
                    workflowInstanceId,
                    existingRow.Id,
                    nextTransactionId,
                    nextTransactionGuid,
                    workflowCompleted,
                    nextExists.ActivityUserId,
                    userId);
            }
            else
            {
                await CompleteAndNotifyAsync(connection, workflowId, instancesTable, workflowInstanceId, userId, cancellationToken);
                await _mailboxSync.SyncInstanceEndTransactionsAsync(
                    workflowId, workflowInstanceId, connection, mailboxForm, cancellationToken);
                workflowCompleted = true;
            }

            if (workflowCompleted)
            {
                nextTransactionId = null;
                nextTransactionGuid = null;
            }

            return new WorkflowLegacyTransactionSyncResult(
                LegacyTransactionSyncStatus.ReviewUpdated,
                workflowInstanceId,
                existingRow.Id,
                nextTransactionId,
                nextTransactionGuid,
                workflowCompleted);
        }

        // review empty or not given
        if (existingRow != null)
        {
            return new WorkflowLegacyTransactionSyncResult(
                LegacyTransactionSyncStatus.StepAlreadyThere,
                workflowInstanceId,
                existingRow.Id,
                null,
                null,
                WorkflowCompleted: false);
        }

        // Opening a stage directly: a caller-chosen user still wins, as it does everywhere else.
        IReadOnlyList<Guid>? openDynamicUsers = null;
        if (activityUserId is null && _dynamicAssignees != null && !IsEndStage(targetStep))
        {
            openDynamicUsers = await _dynamicAssignees.ResolveAsync(
                connection, workflowId, workflowInstanceId, targetStep, mailboxForm, userId, cancellationToken);
            if (openDynamicUsers is { Count: > 0 })
            {
                currentStepAssignee = openDynamicUsers[0];
                resolvedActivityUserId = await RedirectToDelegateAsync(
                    workflowId, txActivityId, currentStepAssignee, cancellationToken);
            }
        }

        var (insertedId, insertedGuid) = await InsertOpenTransactionForDefinitionStepAsync(
            connection,
            transactionTable,
            workflowInstanceId,
            targetStep,
            txActivityId,
            resolvedActivityUserId,
            userId,
            ruleId: null,
            cancellationToken);

        if (openDynamicUsers is { Count: > 0 })
        {
            await WorkflowLegacyMailboxSyncService.SetDynamicUserIdsAsync(
                connection,
                transactionTable,
                insertedId,
                SwapDelegate(openDynamicUsers, currentStepAssignee, resolvedActivityUserId),
                cancellationToken);
        }

        await _mailboxSync.SyncTransactionRowAsync(
            workflowId, insertedId, connection, mailboxForm, cancellationToken);

        if (resolvedActivityUserId != currentStepAssignee)
        {
            await _delegationMail.RecordRedirectAndNotifyAsync(
                connection, workflowId, workflowInstanceId, insertedId, targetStep.Name,
                currentStepAssignee, resolvedActivityUserId, cancellationToken);
        }

        var insertedEndStage = IsEndStage(targetStep);
        if (insertedEndStage)
        {
            await CompleteAndNotifyAsync(connection, workflowId, instancesTable, workflowInstanceId, userId, cancellationToken);
            await _mailboxSync.SyncInstanceEndTransactionsAsync(
                workflowId, workflowInstanceId, connection, mailboxForm, cancellationToken);
            _logger.LogInformation(
                "END stage inserted for workflow instance {WorkflowInstanceId}; instance marked completed",
                workflowInstanceId);
        }

        _logger.LogInformation(
            "Inserted step transaction {TransactionId} order {Order} activityId {ActivityId}",
            insertedId, targetStep.Order, txActivityId);

        return new WorkflowLegacyTransactionSyncResult(
            LegacyTransactionSyncStatus.StepInserted,
            workflowInstanceId,
            insertedId,
            null,
            insertedGuid,
            insertedEndStage);
    }

    internal static string ResolveTransactionActivityId(WorkflowStep step, string requestActivityId)
    {
        if (!string.IsNullOrWhiteSpace(step.ActivityId))
            return step.ActivityId.Trim();

        return requestActivityId.Trim();
    }

    internal static string? ResolveTransactionStageType(WorkflowStep step) =>
        !string.IsNullOrWhiteSpace(step.StageType)
            ? step.StageType.Trim()
            : step.StepType.ToString();

    internal static bool IsEndStage(WorkflowStep step) =>
        string.Equals(ResolveTransactionStageType(step), EndStageType, StringComparison.OrdinalIgnoreCase);

    internal static bool IsEndReview(string? review) =>
        string.Equals(review?.Trim(), EndStageType, StringComparison.OrdinalIgnoreCase);

    internal static bool IsForwardReview(string? review) =>
        string.Equals(review?.Trim(), "Forward", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Inserts a closed Forward audit row (unique activity_id) so history lists each forward
    /// without closing the open step (review must stay empty on the open row).
    /// <c>created_by</c> is who the request was forwarded FROM, <c>modified_by</c> who did it (the SLA system
    /// user for an SLA escalation), <c>activity_user_id</c> who it went TO.
    /// </summary>
    private static async Task InsertForwardHistoryTransactionAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        WorkflowStep step,
        string openActivityId,
        Guid forwardedToUserId,
        Guid forwardedFromUserId,
        Guid forwardedByUserId,
        CancellationToken cancellationToken)
    {
        // Keep under varchar(128): base activity + marker + short guid.
        var marker = Guid.NewGuid().ToString("N")[..12];
        var fwdActivityId = $"{openActivityId}#fwd#{marker}";
        if (fwdActivityId.Length > 128)
            fwdActivityId = $"fwd#{marker}";

        var sql = $@"
INSERT INTO {transactionTable}
    (workflow_instance_id, activity_id, rule_id, stage_type, stage_name, review, action_status,
     activity_user_id, created_at, created_by, modified_at, modified_by, is_deleted, transaction_guid)
VALUES
    (@WorkflowInstanceId, @ActivityId, NULL, @StageType, @StageName, @Review, @ActionStatus,
     @ActivityUserId, now(), @CreatedBy, now(), @ModifiedBy, false, gen_random_uuid());";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@ActivityId", fwdActivityId);
        cmd.Parameters.AddWithValue("@StageType", (object?)ResolveTransactionStageType(step) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@StageName", step.Name);
        cmd.Parameters.AddWithValue("@Review", "Forward");
        cmd.Parameters.AddWithValue("@ActionStatus", ActionStatusCompleted);
        cmd.Parameters.AddWithValue("@ActivityUserId", forwardedToUserId);
        cmd.Parameters.AddWithValue("@CreatedBy", forwardedFromUserId);
        cmd.Parameters.AddWithValue("@ModifiedBy", forwardedByUserId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>The first user in the step row's <c>user_ids</c> (comma-separated guids) other than <paramref name="except"/>.</summary>
    private static async Task<Guid?> FirstStepUserAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionId,
        Guid except,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            $"SELECT user_ids FROM {transactionTable} WHERE id = @Id;", connection);
        cmd.Parameters.AddWithValue("@Id", transactionId);
        var raw = await cmd.ExecuteScalarAsync(cancellationToken) as string;
        return ParseUserIds(raw).Cast<Guid?>().FirstOrDefault(id => id != except);
    }

    internal static IEnumerable<Guid> ParseUserIds(string? raw) =>
        (raw ?? string.Empty)
            .Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries)
            .Select(part => Guid.TryParse(part.Trim(), out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty && id != WorkflowSlaBackgroundService.SystemUserId);

    private static async Task ReassignOpenTransactionAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionId,
        Guid activityUserId,
        Guid modifiedByUserId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
UPDATE {transactionTable}
SET activity_user_id = @ActivityUserId,
    modified_at = now(),
    modified_by = @ModifiedBy
WHERE id = @Id
  AND is_deleted = false
  AND action_status = @ActionStatusOpen
  AND (review IS NULL OR BTRIM(review) = '');";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ActivityUserId", activityUserId);
        cmd.Parameters.AddWithValue("@ModifiedBy", modifiedByUserId);
        cmd.Parameters.AddWithValue("@Id", transactionId);
        cmd.Parameters.AddWithValue("@ActionStatusOpen", ActionStatusOpen);
        var updated = await cmd.ExecuteNonQueryAsync(cancellationToken);
        if (updated == 0)
            throw new InvalidOperationException("Cannot forward: open transaction was not found or already completed.");
    }

    private sealed record TransactionRow(int Id, string? Review, int ActionStatus, Guid? ActivityUserId);

    private static async Task<TransactionRow?> FindTransactionRowForStepAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        WorkflowStep step,
        string txActivityId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
SELECT id, review, action_status, activity_user_id
FROM {transactionTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
  AND (
        activity_id = @TxActivityId
     OR activity_id = @RequestActivityId
     OR activity_id = @StepIdD
     OR activity_id = @StepIdN
     OR (@StepActivityId IS NOT NULL AND activity_id = @StepActivityId)
  )
ORDER BY id DESC
LIMIT 1;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@TxActivityId", txActivityId);
        cmd.Parameters.AddWithValue("@RequestActivityId", txActivityId);
        cmd.Parameters.AddWithValue("@StepIdD", step.Id.ToString("D"));
        cmd.Parameters.AddWithValue("@StepIdN", step.Id.ToString("N"));
        // Explicit NpgsqlDbType.Varchar (not AddWithValue) -- when the CLR value is
        // DBNull.Value, AddWithValue leaves the parameter type as Unknown, and Postgres
        // can't infer it from a bare "@StepActivityId IS NOT NULL" comparison, causing
        // 42P08 "could not determine data type of parameter" (confirmed empirically).
        cmd.Parameters.Add(new NpgsqlParameter("StepActivityId", NpgsqlDbType.Varchar)
        {
            Value = (object?)step.ActivityId ?? DBNull.Value
        });

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new TransactionRow(
            reader.GetInt32(0),
            reader.IsDBNull(1) ? null : reader.GetString(1),
            reader.GetInt32(2),
            reader.IsDBNull(3) ? null : reader.GetGuid(3));
    }

    private static async Task UpdateReviewAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionId,
        WorkflowStep step,
        string txActivityId,
        string review,
        Guid activityUserId,
        Guid modifiedByUserId,
        string? ruleId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
UPDATE {transactionTable}
SET activity_id = @ActivityId,
    rule_id = @RuleId,
    stage_type = @StageType,
    stage_name = @StageName,
    review = @Review,
    action_status = @ActionStatus,
    activity_user_id = @ActivityUserId,
    modified_at = now(),
    modified_by = @ModifiedBy
WHERE id = @Id AND is_deleted = false;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ActivityId", txActivityId);
        cmd.Parameters.AddWithValue("@RuleId", (object?)ruleId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@StageType", (object?)ResolveTransactionStageType(step) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@StageName", step.Name);
        cmd.Parameters.AddWithValue("@Review", review);
        cmd.Parameters.AddWithValue("@ActionStatus", ActionStatusCompleted);
        cmd.Parameters.AddWithValue("@ActivityUserId", activityUserId);
        cmd.Parameters.AddWithValue("@ModifiedBy", modifiedByUserId);
        cmd.Parameters.AddWithValue("@Id", transactionId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task CompleteWorkflowInstanceAsync(
        NpgsqlConnection connection,
        string instancesTable,
        Guid workflowInstanceId,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
UPDATE {instancesTable}
SET status = @Status,
    completed_at_utc = now(),
    last_activity_at_utc = now()
WHERE id = @WorkflowInstanceId;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Status", (int)WorkflowInstanceStatus.Completed);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Marks the instance completed, then emails original assignees whose steps went to a delegate.</summary>
    private async Task CompleteAndNotifyAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        string instancesTable,
        Guid workflowInstanceId,
        Guid userId,
        CancellationToken cancellationToken)
    {
        await CompleteWorkflowInstanceAsync(connection, instancesTable, workflowInstanceId, userId, cancellationToken);
        await _delegationMail.NotifyCompletedAsync(connection, workflowId, workflowInstanceId, cancellationToken);
    }

    /// <summary>
    /// Returns the assignee's active delegate for this workflow/stage (dated, non-draft,
    /// "redirect new requests" on), or the assignee unchanged when there is none.
    /// </summary>
    private async Task<Guid> RedirectToDelegateAsync(
        Guid workflowId,
        string activityId,
        Guid assigneeUserId,
        CancellationToken cancellationToken)
    {
        if (_tenantContext.TenantId is not { } tenantId)
            return assigneeUserId;

        var delegateUserId = await _delegations.ResolveDelegateAsync(
            tenantId,
            workflowId,
            activityId,
            assigneeUserId,
            DateOnly.FromDateTime(DateTime.UtcNow),
            cancellationToken);
        if (delegateUserId is not { } delegateId || delegateId == assigneeUserId)
            return assigneeUserId;

        _logger.LogInformation(
            "Delegation: routing workflow {WorkflowId} activity {ActivityId} from {AssigneeUserId} to delegate {DelegateUserId}",
            workflowId,
            activityId,
            assigneeUserId,
            delegateId);
        return delegateId;
    }

    /// <summary>
    /// The Dynamic User people for the stage this review opens, or null when that stage has none, the caller picked
    /// the assignee, or it is already open (a retry keeps the people it was assigned to).
    /// </summary>
    private async Task<IReadOnlyList<Guid>?> ResolveNextDynamicUsersAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowId,
        Guid workflowInstanceId,
        WorkflowStep targetStep,
        IReadOnlyList<WorkflowStep> orderedSteps,
        string? review,
        bool endWorkflow,
        WorkflowStep? overrideNextStep,
        Guid? overrideNextAssigneeUserId,
        MailboxFormSnapshot? mailboxForm,
        Guid userId,
        CancellationToken cancellationToken)
    {
        if (_dynamicAssignees == null || overrideNextAssigneeUserId != null || endWorkflow || IsEndReview(review))
            return null;

        var nextStep = overrideNextStep;
        if (nextStep == null)
        {
            if (WorkflowStepActionsHelper.FindMatchingAction(targetStep, review) != null)
                nextStep = WorkflowStepActionsHelper.ResolveNextStepByReview(targetStep, review, orderedSteps);
            else if (WorkflowStepActionsHelper.ParseActions(targetStep.ActionsJson).Count == 0)
                nextStep = orderedSteps.Where(s => s.Order > targetStep.Order).OrderBy(s => s.Order).FirstOrDefault();
        }

        if (nextStep == null || IsEndStage(nextStep))
            return null;

        var nextActivityId = ResolveTransactionActivityId(nextStep, nextStep.ActivityId ?? nextStep.Id.ToString("D"));
        var existing = await FindTransactionRowForStepAsync(
            connection, transactionTable, workflowInstanceId, nextStep, nextActivityId, cancellationToken);
        if (existing != null && string.IsNullOrWhiteSpace(existing.Review))
            return null;

        return await _dynamicAssignees.ResolveAsync(
            connection, workflowId, workflowInstanceId, nextStep, mailboxForm, userId, cancellationToken);
    }

    /// <summary>When delegation sent the first person's task to their delegate, the delegate takes their place.</summary>
    private static IReadOnlyList<Guid> SwapDelegate(IReadOnlyList<Guid> users, Guid assignee, Guid activityUser) =>
        assignee == activityUser
            ? users
            : users.Select(id => id == assignee ? activityUser : id).Distinct().ToList();

    /// <summary>
    /// Resolve who owns the newly opened next step.
    /// Priority: step approvers → form First Approver → share owner → fallback (often the actor).
    /// </summary>
    private async Task<(Guid ActivityUserId, Guid CreatedByUserId)> ResolveNextStepAssigneeAsync(
        NpgsqlConnection connection,
        Guid workflowInstanceId,
        WorkflowStep nextStep,
        Guid resolvedActivityUserId,
        Guid currentUserId,
        MailboxFormSnapshot? mailboxForm,
        CancellationToken cancellationToken)
    {
        var approvers = nextStep.GetApproverIds();
        if (approvers.Count > 0)
            return (approvers[0], currentUserId);

        if (nextStep.IsForAllUsers())
        {
            var everyone = await WorkflowAllUsers.ListAsync(connection, nextStep.WorkflowId, cancellationToken);
            if (everyone.Count > 0)
                return (everyone[0], currentUserId);
        }

        // Group-only stage: its current members (the inbox sync then gives every member a copy).
        foreach (var groupId in nextStep.GetApproverGroupIds())
        {
            var members = await WorkflowSlaGroupEscalation.ListMembersAsync(connection, groupId, cancellationToken);
            if (members.Count > 0)
                return (members[0], currentUserId);
        }

        // Document Approval / Manual User often has no AssignedToUserId — take First Approver from form.
        try
        {
            var fromForm = await WorkflowFormAssigneeResolver.TryResolveFromFormAsync(
                connection,
                mailboxForm?.FormId,
                mailboxForm?.FormDataJson,
                cancellationToken);
            if (fromForm is Guid formAssignee && formAssignee != Guid.Empty)
            {
                _logger.LogInformation(
                    "Assigning workflow instance {InstanceId} next step '{StepName}' to form First Approver {AssigneeUserId}",
                    workflowInstanceId,
                    nextStep.Name,
                    formAssignee);
                return (formAssignee, currentUserId);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                ex,
                "Failed to resolve First Approver from form for instance {InstanceId}; continuing assignee fallback",
                workflowInstanceId);
        }

        try
        {
            var shareOwnerId = await _itemShares.GetActiveWorkflowShareOwnerUserIdAsync(
                workflowInstanceId,
                cancellationToken);
            if (shareOwnerId is Guid ownerId && ownerId != Guid.Empty)
            {
                _logger.LogInformation(
                    "Returning workflow instance {InstanceId} next step to share owner {OwnerUserId} after guest move-next",
                    workflowInstanceId,
                    ownerId);
                return (ownerId, ownerId);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                ex,
                "Failed to resolve workflow share owner for instance {InstanceId}; using default next assignee",
                workflowInstanceId);
        }

        return (resolvedActivityUserId, currentUserId);
    }

    private static async Task<(int Id, Guid Guid)> InsertOpenTransactionForDefinitionStepAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        WorkflowStep step,
        string txActivityId,
        Guid activityUserId,
        Guid createdByUserId,
        string? ruleId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
INSERT INTO {transactionTable}
    (workflow_instance_id, activity_id, rule_id, stage_type, stage_name, review, action_status,
     activity_user_id, created_at, created_by, is_deleted, transaction_guid)
VALUES
    (@WorkflowInstanceId, @ActivityId, @RuleId, @StageType, @StageName, NULL, @ActionStatus,
     @ActivityUserId, now(), @CreatedBy, false, gen_random_uuid())
RETURNING id;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@ActivityId", txActivityId);
        cmd.Parameters.AddWithValue("@RuleId", (object?)ruleId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@StageType", (object?)ResolveTransactionStageType(step) ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@StageName", step.Name);
        cmd.Parameters.AddWithValue("@ActionStatus", ActionStatusOpen);
        cmd.Parameters.AddWithValue("@ActivityUserId", activityUserId);
        cmd.Parameters.AddWithValue("@CreatedBy", createdByUserId);
        var id = Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken));

        var guidSql = $"SELECT transaction_guid FROM {transactionTable} WHERE id = @Id AND is_deleted = false";
        await using var guidCmd = new NpgsqlCommand(guidSql, connection);
        guidCmd.Parameters.AddWithValue("@Id", id);
        var guidResult = await guidCmd.ExecuteScalarAsync(cancellationToken);
        var guid = guidResult == null || guidResult == DBNull.Value ? Guid.Empty : (Guid)guidResult;
        return (id, guid);
    }

    private static async Task<int?> FindOpenNextTransactionIdAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        int completedTransactionId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
SELECT id
FROM {transactionTable}
WHERE is_deleted = false
  AND workflow_instance_id = @WorkflowInstanceId
  AND id <> @CompletedId
  AND action_status = 0
  AND UPPER(TRIM(COALESCE(stage_type, ''))) <> 'END'
ORDER BY id DESC
LIMIT 1;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@CompletedId", completedTransactionId);
        var result = await cmd.ExecuteScalarAsync(cancellationToken);
        return result == null || result == DBNull.Value ? null : Convert.ToInt32(result);
    }

    private static async Task<Guid?> ResolveTransactionGuidAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionId,
        CancellationToken cancellationToken)
    {
        var sql = $"SELECT transaction_guid FROM {transactionTable} WHERE id = @Id AND is_deleted = false";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", transactionId);
        var result = await cmd.ExecuteScalarAsync(cancellationToken);
        return result == null || result == DBNull.Value ? null : (Guid)result;
    }
}
