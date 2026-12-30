using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Builds instance history from <c>transaction_{workflowSuffix}</c> for the given instance.
/// One transaction row = one timeline entry (start, ap_agent, verified, approved, completed, …).
/// </summary>
public sealed class WorkflowInstanceHistoryService : IWorkflowInstanceHistoryService
{
    private const string EndStageType = "END";
    private const int ActionStatusOpen = 0;
    private const int ActionStatusCompleted = 1;

    private readonly ITenantContext _tenantContext;
    private readonly IUserEmailLookup _userEmails;

    public WorkflowInstanceHistoryService(
        ITenantContext tenantContext,
        IUserEmailLookup userEmails)
    {
        _tenantContext = tenantContext;
        _userEmails = userEmails;
    }

    public async Task<WorkflowInstanceHistoryResult?> GetHistoryAsync(
        Guid workflowId,
        Guid instanceId,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new InvalidOperationException("Tenant connection string not resolved.");

        var suffix = workflowId.ToString("N")[..8];
        var instancesTable = $"workflow.workflow_instances_{suffix}";
        var transactionTable = $"workflow.transaction_{suffix}";

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var instance = await LoadInstanceHeaderAsync(
            connection, instancesTable, suffix, workflowId, instanceId, cancellationToken);
        if (instance == null)
            return null;

        var transactions = await TableExistsAsync(connection, $"transaction_{suffix}", cancellationToken)
            ? await LoadTransactionsAsync(connection, transactionTable, instanceId, cancellationToken)
            : Array.Empty<TransactionHistoryRow>();

        var userIds = transactions
            .SelectMany(t => new[] { t.CreatedBy, t.ModifiedBy, t.ActivityUserId }
                .Concat(WorkflowLegacyTransactionSyncService.ParseUserIds(t.UserIds).Cast<Guid?>()))
            .Where(id => id is { } g && g != Guid.Empty)
            .Cast<Guid>()
            .Distinct();
        var profileByUserId = await _userEmails.GetProfilesAsync(userIds, cancellationToken);

        var flows = new List<WorkflowInstanceHistoryFlowDto>();
        var sequence = 0;

        var timeline = TimelineRows(transactions).ToList();
        for (var i = 0; i < timeline.Count; i++)
        {
            sequence++;
            // SLA "Escalate to stage": the stage the request was moved to is the next step in time.
            var movedToStage = IsSlaStageEscalation(timeline[i]) && i + 1 < timeline.Count
                ? StageDisplay(timeline[i + 1])
                : null;
            flows.Add(MapTransactionToFlow(sequence, timeline[i], profileByUserId, movedToStage));
        }

        // N-06: steps a key call wrote say how (via MCP / the API, client, key hint).
        var via = await LoadViaAsync(connection, workflowId, instanceId, cancellationToken);
        if (via.Count > 0)
        {
            for (var i = 0; i < flows.Count; i++)
            {
                if (via.TryGetValue(flows[i].TransactionRowId, out var v))
                    flows[i] = flows[i] with { Via = v.Via, ViaClient = v.Client, ViaKeyHint = v.KeyHint };
            }
        }

        var nextOpen = transactions.LastOrDefault(t => t.ActionStatus == ActionStatusOpen);
        Guid? nextActionUserId = nextOpen?.ActivityUserId is { } a && a != Guid.Empty ? a : null;
        var nextActionUser = ResolveUserEmail(nextActionUserId, profileByUserId);

        return new WorkflowInstanceHistoryResult(
            workflowId,
            instanceId,
            instance.WorkflowName,
            instance.ReferenceNumber,
            instance.Status,
            ((WorkflowInstanceStatus)instance.Status).ToString(),
            flows.Count,
            nextActionUserId,
            nextActionUser,
            flows);
    }

    private const string ForwardMarkerTag = "#fwd#";

    private static bool IsSlaUser(Guid? userId) => userId == WorkflowSlaBackgroundService.SystemUserId;

    /// <summary>A Forward written by the SLA (escalate to a user).</summary>
    private static bool IsSlaForward(TransactionHistoryRow tx) =>
        IsForwardReview(tx.Review) && (IsSlaUser(tx.ModifiedBy) || IsSlaUser(tx.CreatedBy));

    /// <summary>A stage the SLA closed to move the request to another stage ("Escalate to stage").</summary>
    private static bool IsSlaStageEscalation(TransactionHistoryRow tx) =>
        string.Equals(tx.Review?.Trim(), WorkflowSlaTimerService.EscalationReview, StringComparison.OrdinalIgnoreCase);

    private static string StageDisplay(TransactionHistoryRow tx)
    {
        var label = string.IsNullOrWhiteSpace(tx.StageName) ? tx.StageType : tx.StageName;
        return string.IsNullOrWhiteSpace(label) ? "Stage" : label;
    }

    private static bool IsForwardMarker(TransactionHistoryRow tx) =>
        IsForwardReview(tx.Review)
        && tx.ActivityId is { } a
        && (a.Contains(ForwardMarkerTag, StringComparison.Ordinal) || a.StartsWith("fwd#", StringComparison.Ordinal));

    /// <summary>
    /// The rows in the order things happened. A Forward / SLA escalation moves the open stage row to the new
    /// person (the row itself is reused), so a forwarded stage is shown as: the stage as first assigned (to the
    /// person it was forwarded FROM), each Forward / Escalated step, then the new person's own action when
    /// they act. Stages that were never forwarded are shown as before.
    /// </summary>
    private static IEnumerable<TransactionHistoryRow> TimelineRows(IReadOnlyList<TransactionHistoryRow> transactions)
    {
        var markers = transactions.Where(IsForwardMarker).ToList();
        if (markers.Count == 0)
            return transactions;

        var stages = transactions.Where(t => !IsForwardMarker(t)).ToList();
        var markersByStage = new Dictionary<int, List<TransactionHistoryRow>>();
        foreach (var marker in markers)
        {
            var tagAt = marker.ActivityId!.IndexOf(ForwardMarkerTag, StringComparison.Ordinal);
            var baseActivity = tagAt > 0 ? marker.ActivityId[..tagAt] : null;
            var owner = baseActivity == null
                ? null
                : stages
                    .Where(s => s.ActivityId == baseActivity && s.CreatedAt <= marker.CreatedAt)
                    .OrderByDescending(s => s.CreatedAt)
                    .ThenByDescending(s => s.Id)
                    .FirstOrDefault();
            if (owner == null)
                continue;
            if (!markersByStage.TryGetValue(owner.Id, out var list))
                markersByStage[owner.Id] = list = [];
            list.Add(marker);
        }

        var timeline = new List<(DateTime At, int Id, int Order, TransactionHistoryRow Row)>();
        var attached = markersByStage.Values.SelectMany(l => l).Select(m => m.Id).ToHashSet();
        foreach (var tx in transactions)
        {
            if (IsForwardMarker(tx))
            {
                // Attached markers are added with their stage below; others stay where they are.
                if (!attached.Contains(tx.Id))
                    timeline.Add((tx.CreatedAt, tx.Id, 0, tx));
                continue;
            }

            if (!markersByStage.TryGetValue(tx.Id, out var stageMarkers))
            {
                timeline.Add((tx.CreatedAt, tx.Id, 0, tx));
                continue;
            }

            stageMarkers.Sort((a, b) => a.CreatedAt != b.CreatedAt ? a.CreatedAt.CompareTo(b.CreatedAt) : a.Id.CompareTo(b.Id));

            // Who had the stage first: the first forward's FROM (unknown for escalations recorded before this
            // was kept, which were written by the SLA user).
            // Escalations recorded before this was kept were written by the SLA user: fall back to the stage's
            // own users (a "Users" stage keeps them in user_ids).
            var firstFrom = stageMarkers[0].CreatedBy;
            var originalAssignee = firstFrom is { } f && f != Guid.Empty && !IsSlaUser(f)
                ? firstFrom
                : WorkflowLegacyTransactionSyncService.ParseUserIds(tx.UserIds)
                    .Cast<Guid?>()
                    .FirstOrDefault(id => id != stageMarkers[0].ActivityUserId);
            if (originalAssignee != null && IsSlaUser(stageMarkers[0].CreatedBy))
                stageMarkers[0] = stageMarkers[0] with { CreatedBy = originalAssignee };
            timeline.Add((tx.CreatedAt, tx.Id, 0, tx with
            {
                ActivityUserId = originalAssignee,
                ActionStatus = ActionStatusOpen,
                ModifiedAt = null,
                ModifiedBy = null,
                Review = null,
            }));

            foreach (var marker in stageMarkers)
                timeline.Add((marker.CreatedAt, marker.Id, 1, marker));

            // The new person's own action (submit / approve / complete), when they have acted, shown at the
            // time they acted. Not for an SLA escalation: "Escalated — stage" stands for the escalated person's
            // work on the stage, and the next step of the flow follows it.
            if (!stageMarkers.Any(IsSlaForward)
                && (!string.IsNullOrWhiteSpace(tx.Review) || tx.ActionStatus == ActionStatusCompleted))
            {
                var actedAt = tx.ModifiedAt ?? stageMarkers[^1].CreatedAt;
                timeline.Add((actedAt, tx.Id, 2, tx with { CreatedAt = actedAt }));
            }
        }

        return timeline
            .OrderBy(e => e.At)
            .ThenBy(e => e.Order)
            .ThenBy(e => e.Id)
            .Select(e => e.Row);
    }

    private static WorkflowInstanceHistoryFlowDto MapTransactionToFlow(
        int sequence,
        TransactionHistoryRow tx,
        IReadOnlyDictionary<Guid, UserProfileLookupDto> profileByUserId,
        string? movedToStage = null)
    {
        var stageLabel = string.IsNullOrWhiteSpace(tx.StageName) ? tx.StageType : tx.StageName;
        var stageDisplay = string.IsNullOrWhiteSpace(stageLabel) ? "Stage" : stageLabel;
        var createdByName = ResolveUserEmail(tx.CreatedBy, profileByUserId);
        var modifiedByName = ResolveUserEmail(tx.ModifiedBy, profileByUserId);
        Guid? actionUserId = tx.ActivityUserId is { } au && au != Guid.Empty ? au : null;
        var actionUser = ResolveUserEmail(actionUserId, profileByUserId);

        string action;
        string title;
        string? description;

        if (WorkflowStepTransitionHelper.IsReinitiateReview(tx.Review))
        {
            action = "submit";
            title = "Re-initiated";
            description = "Request sent back through the workflow";
        }
        else if (string.Equals(tx.StageType, EndStageType, StringComparison.OrdinalIgnoreCase))
        {
            action = "complete";
            title = "Completed";
            description = string.IsNullOrWhiteSpace(tx.Review) ? "Workflow finished" : tx.Review;
        }
        else if (!string.IsNullOrWhiteSpace(tx.Review))
        {
            action = "submit";
            if (IsForwardReview(tx.Review))
            {
                action = "forward";
                var toUser = actionUser ?? "user";
                // created_by = forwarded FROM (unless an old escalation row, written by the SLA user).
                var fromUser = IsSlaUser(tx.CreatedBy) ? null : createdByName;
                if (IsSlaUser(tx.ModifiedBy) || IsSlaUser(tx.CreatedBy))
                {
                    title = $"Escalated — {stageDisplay}";
                    description = fromUser != null
                        ? $"Escalated by SLA from {fromUser} to {toUser}"
                        : $"Escalated by SLA to {toUser}";
                }
                else
                {
                    title = "Forwarded";
                    description = fromUser != null && !string.Equals(fromUser, toUser, StringComparison.OrdinalIgnoreCase)
                        ? $"Forwarded from {fromUser} to {toUser}"
                        : $"Forwarded to {toUser}";
                }
            }
            else if (IsSlaStageEscalation(tx))
            {
                // Escalate to stage: named after the stage the request was moved to.
                title = $"Escalated — {movedToStage ?? stageDisplay}";
                description = movedToStage != null
                    ? $"Moved by SLA from {stageDisplay} to {movedToStage}"
                    : "Moved by SLA";
            }
            else if (AgentStepDetector.IsAgentStageType(tx.StageType))
            {
                // Generic Agent Builder step: the review text is the route label the engine chose (e.g. QUALIFY).
                title = $"Agent — {stageDisplay}";
                description = $"Review: {tx.Review}";
            }
            else if (IsApAgentStage(tx))
            {
                title = "AP Agent";
                description = $"Review: {tx.Review}";
            }
            else if (IsRejectedReview(tx.Review))
            {
                // Before "Verified": a rejection on a verify stage is still a rejection.
                title = $"Rejected — {stageDisplay}";
                description = $"Review: {tx.Review}";
            }
            else if (IsVerifiedStage(tx))
            {
                title = "Verified";
                description = $"Review: {tx.Review}";
            }
            else if (IsApprovedReview(tx.Review))
            {
                title = "Approved";
                description = tx.Review;
            }
            else
            {
                title = $"Submitted — {stageDisplay}";
                description = tx.Review;
            }
        }
        else if (tx.ActionStatus == ActionStatusCompleted)
        {
            action = "move";
            title = $"Step completed — {stageDisplay}";
            description = null;
        }
        else
        {
            action = "move";
            if (sequence == 1)
            {
                title = "Started";
                description = $"Moved to {stageDisplay}";
            }
            else
            {
                title = $"Moved to {stageDisplay}";
                description = tx.ActivityId;
            }
        }

        // occurredAt = when the stage row was created; performedAt = when modifiedBy acted (review/complete).
        var occurredAt = tx.CreatedAt;
        var performedAt = ResolvePerformedAt(tx, action);

        var milestone = ResolveMilestone(tx, action, sequence);
        var performerId = ResolvePerformerUserId(tx, action);
        var performerName = ResolveUserEmail(performerId, profileByUserId);
        // Portal visitors are ExternalUser accounts, so their actions came from a portal
        var viaPortal = performerId is { } pid
            && profileByUserId.TryGetValue(pid, out var performerProfile)
            && string.Equals(performerProfile.Role, "ExternalUser", StringComparison.OrdinalIgnoreCase);

        return new WorkflowInstanceHistoryFlowDto(
            sequence,
            tx.Id,
            milestone,
            action,
            title,
            description,
            occurredAt,
            performedAt,
            performerId,
            performerName,
            stageDisplay,
            tx.StageType,
            tx.ActivityId,
            actionUserId,
            actionUser,
            tx.CreatedBy,
            createdByName,
            tx.ModifiedBy,
            modifiedByName,
            tx.Review,
            tx.ActionStatus,
            viaPortal);
    }

    /// <summary>
    /// When a review/complete was done by <c>modifiedBy</c>, use <c>ModifiedAt</c> for performedAt;
    /// otherwise fall back to CreatedAt (stage opened / not yet acted).
    /// </summary>
    private static DateTime ResolvePerformedAt(TransactionHistoryRow tx, string action)
    {
        if (action is "submit" or "complete" or "forward"
            || tx.ActionStatus == ActionStatusCompleted
            || tx.ModifiedBy is { } mod && mod != Guid.Empty)
        {
            return tx.ModifiedAt ?? tx.CreatedAt;
        }

        return tx.CreatedAt;
    }

    private static Guid? ResolvePerformerUserId(TransactionHistoryRow tx, string action) =>
        action is "submit" or "complete" or "forward"
            ? tx.ModifiedBy ?? tx.CreatedBy
            : tx.CreatedBy;

    private static string ResolveMilestone(TransactionHistoryRow tx, string action, int sequence)
    {
        if (WorkflowStepTransitionHelper.IsReinitiateReview(tx.Review))
            return "reinitiated";

        if (string.Equals(tx.StageType, EndStageType, StringComparison.OrdinalIgnoreCase) || action == "complete")
            return "completed";

        if (action == "forward" || IsForwardReview(tx.Review))
            return IsSlaUser(tx.ModifiedBy) || IsSlaUser(tx.CreatedBy) ? "escalated" : "forwarded";

        if (IsSlaStageEscalation(tx))
            return "escalated";

        if (IsApAgentStage(tx))
            return "ap_agent";

        if (sequence == 1 && action == "move")
            return "start";

        var stage = (tx.StageName ?? tx.StageType ?? string.Empty).ToLowerInvariant();

        if (stage.Contains("start", StringComparison.Ordinal) && action == "move")
            return "start";

        if (!string.IsNullOrWhiteSpace(tx.Review))
        {
            if (IsRejectedReview(tx.Review))
                return "rejected";
            if (IsVerifiedStage(tx) || stage.Contains("verify", StringComparison.Ordinal))
                return "verified";
            if (IsApprovedReview(tx.Review) || stage.Contains("approv", StringComparison.Ordinal))
                return "approved";
            return "submitted";
        }

        if (stage.Contains("verify", StringComparison.Ordinal) || stage.Contains("verifier", StringComparison.Ordinal))
            return "verified";
        if (stage.Contains("approv", StringComparison.Ordinal))
            return "approved";

        return action == "move" ? "moved" : "submitted";
    }

    private static bool IsForwardReview(string? review) =>
        string.Equals(review?.Trim(), "Forward", StringComparison.OrdinalIgnoreCase);

    private static bool IsApAgentStage(TransactionHistoryRow tx) =>
        string.Equals(tx.StageType, "AP_AGENT", StringComparison.OrdinalIgnoreCase)
        || (tx.StageName?.Contains("ap agent", StringComparison.OrdinalIgnoreCase) ?? false)
        || (tx.StageName?.Contains("apagent", StringComparison.OrdinalIgnoreCase) ?? false);

    private static bool IsVerifiedStage(TransactionHistoryRow tx)
    {
        var stage = (tx.StageName ?? tx.StageType ?? string.Empty);
        return stage.Contains("verify", StringComparison.OrdinalIgnoreCase)
            || stage.Contains("verifier", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsRejectedReview(string review) =>
        review.Trim().StartsWith("Reject", StringComparison.OrdinalIgnoreCase);

    private static bool IsApprovedReview(string review) =>
        review.Contains("approve", StringComparison.OrdinalIgnoreCase)
        || string.Equals(review.Trim(), "APPROVED", StringComparison.OrdinalIgnoreCase);

    private static string? ResolveUserEmail(
        Guid? userId,
        IReadOnlyDictionary<Guid, UserProfileLookupDto> profileByUserId)
    {
        if (userId is not { } id || id == Guid.Empty)
            return null;

        return profileByUserId.TryGetValue(id, out var profile) ? profile.Email : null;
    }

    private static async Task<InstanceHeaderRow?> LoadInstanceHeaderAsync(
        NpgsqlConnection connection,
        string instancesTable,
        string suffix,
        Guid workflowId,
        Guid instanceId,
        CancellationToken cancellationToken)
    {
        if (!await TableExistsAsync(connection, $"workflow_instances_{suffix}", cancellationToken))
            return null;

        var sql = $"""
            SELECT workflow_name, reference_number, status
            FROM {instancesTable}
            WHERE id = @InstanceId AND workflow_id = @WorkflowId
            LIMIT 1;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return new InstanceHeaderRow(
            reader.GetString(0),
            reader.IsDBNull(1) ? null : reader.GetString(1),
            reader.GetInt32(2));
    }

    private static async Task<IReadOnlyList<TransactionHistoryRow>> LoadTransactionsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid instanceId,
        CancellationToken cancellationToken)
    {
        var sql = $"""
            SELECT
                id,
                activity_id,
                stage_type,
                stage_name,
                review,
                action_status,
                created_at,
                modified_at,
                created_by,
                modified_by,
                activity_user_id,
                user_ids
            FROM {transactionTable}
            WHERE workflow_instance_id = @InstanceId
              AND is_deleted = false
            ORDER BY created_at ASC, id ASC;
            """;

        var list = new List<TransactionHistoryRow>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            list.Add(new TransactionHistoryRow(
                reader.GetInt32(0),
                reader.IsDBNull(1) ? null : reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.IsDBNull(4) ? null : reader.GetString(4),
                reader.GetInt32(5),
                reader.GetDateTime(6),
                reader.IsDBNull(7) ? null : reader.GetDateTime(7),
                reader.IsDBNull(8) ? null : reader.GetGuid(8),
                reader.IsDBNull(9) ? null : reader.GetGuid(9),
                reader.IsDBNull(10) ? null : reader.GetGuid(10),
                reader.IsDBNull(11) ? null : reader.GetString(11)));
        }

        return list;
    }

    /// <summary>Rows of <c>mcp.request_via</c> (written by the API for key calls) by transaction row id; empty when the table does not exist.</summary>
    private static async Task<IReadOnlyDictionary<int, (string Via, string? Client, string? KeyHint)>> LoadViaAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        Guid instanceId,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<int, (string, string?, string?)>();
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('mcp.request_via') IS NOT NULL;", connection))
        {
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return result;
        }

        const string sql = """
            SELECT "TransactionRowId", "Via", "Client", "KeyHint"
            FROM mcp.request_via
            WHERE "WorkflowId" = @WorkflowId AND "InstanceId" = @InstanceId;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        cmd.Parameters.AddWithValue("@InstanceId", instanceId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result[reader.GetInt32(0)] = (
                reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3));
        }
        return result;
    }

    private static async Task<bool> TableExistsAsync(
        NpgsqlConnection connection,
        string tableName,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'workflow' AND table_name = @TableName;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableName", tableName);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private sealed record InstanceHeaderRow(string WorkflowName, string? ReferenceNumber, int Status);

    private sealed record TransactionHistoryRow(
        int Id,
        string? ActivityId,
        string? StageType,
        string? StageName,
        string? Review,
        int ActionStatus,
        DateTime CreatedAt,
        DateTime? ModifiedAt,
        Guid? CreatedBy,
        Guid? ModifiedBy,
        Guid? ActivityUserId,
        string? UserIds = null);
}
