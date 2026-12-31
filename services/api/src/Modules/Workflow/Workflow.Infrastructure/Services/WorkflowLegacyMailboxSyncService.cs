using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using Npgsql;
using SaaSApp.Workflow.Domain.Entities;
using NpgsqlTypes;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Routes transaction rows to workflow.inbox_*, sent_*, or completed_*.
/// Deduplicates by workflowId + workflowInstanceId + activityId (delete matches, then insert one inbox row per user on the step).
/// </summary>
public sealed class WorkflowLegacyMailboxSyncService : IWorkflowLegacyMailboxSyncService
{
    private const string EndStageType = "END";

    // m.workflow_instance_id/user_id are text -- Postgres has no TRY_CONVERT, so a safe cast
    // to uuid is this regex-guarded CASE (same pattern used across this migration).
    private const string UuidGuard = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
    // Index-friendly ticket match for the mailbox tables (inbox/sent/completed). The former
    // "= @Str OR TryCastUuid(col) = @Guid" could not use ix_<mailbox>_instance_created, so every
    // delete/update/lookup on completion scanned the whole table and ran the uuid regex on each row
    // (~2.2 s per statement on a 238k-row completed table). Ids are stored as canonical text: lower
    // case from .NET, upper case from older SQL Server data; both spellings use the index.
    private const string InstanceIdMatchSql =
        "workflow_instance_id IN (@WorkflowInstanceIdStr, upper(@WorkflowInstanceIdStr))";

    private static string TryCastUuid(string column) =>
        $"(CASE WHEN {column} ~ '{UuidGuard}' THEN {column}::uuid ELSE NULL END)";

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowTableCreator _tableCreator;
    private readonly ILogger<WorkflowLegacyMailboxSyncService> _logger;

    private sealed record MailboxExtraData(
        Guid? RepositoryId,
        Guid? ItemId,
        string? FormId,
        string? FormEntryId,
        string? FormData);

    private readonly IWorkflowJsonStorageService? _workflowJsonStorage;

    // Superusers per workflow (with when each was made superuser), read once per scope from the workflow JSON.
    // Concurrent: the all-workflows inbox loads several workflows at once in one scope.
    private readonly ConcurrentDictionary<Guid, IReadOnlyList<(Guid UserId, DateTimeOffset? AssignedAt)>> _superusersByWorkflow = new();

    public WorkflowLegacyMailboxSyncService(
        ITenantContext tenantContext,
        IWorkflowTableCreator tableCreator,
        ILogger<WorkflowLegacyMailboxSyncService> logger,
        IWorkflowJsonStorageService? workflowJsonStorage = null)
    {
        _tenantContext = tenantContext;
        _tableCreator = tableCreator;
        _logger = logger;
        _workflowJsonStorage = workflowJsonStorage;
    }

    /// <summary>
    /// The workflow's superusers (<c>settings.general.superuser</c>) and when each was made superuser.
    /// </summary>
    private async Task<IReadOnlyList<(Guid UserId, DateTimeOffset? AssignedAt)>> GetSuperusersAsync(
        Guid workflowId,
        CancellationToken cancellationToken)
    {
        if (_workflowJsonStorage == null)
            return Array.Empty<(Guid, DateTimeOffset?)>();
        if (_superusersByWorkflow.TryGetValue(workflowId, out var cached))
            return cached;

        IReadOnlyList<(Guid UserId, DateTimeOffset? AssignedAt)> users;
        try
        {
            var json = await _workflowJsonStorage.GetWorkflowJsonAsync(workflowId, cancellationToken);
            users = WorkflowGeneralUsers.ReadSuperusers(json).Count == 0
                ? Array.Empty<(Guid, DateTimeOffset?)>()
                : WorkflowGeneralUsers.ReadSuperusersWithAssignedAt(
                    json, await GetWorkflowLastSavedAtAsync(workflowId, cancellationToken));
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Could not read superusers for workflow {WorkflowId}", workflowId);
            users = Array.Empty<(Guid, DateTimeOffset?)>();
        }

        _superusersByWorkflow[workflowId] = users;
        return users;
    }

    /// <summary>The workflow's last save (fallback time for superusers saved before stamping existed).</summary>
    private async Task<DateTimeOffset?> GetWorkflowLastSavedAtAsync(Guid workflowId, CancellationToken cancellationToken)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var cmd = new NpgsqlCommand(
            """SELECT COALESCE("ModifiedAtUtc", "CreatedAtUtc") FROM workflow."Workflows" WHERE "Id" = @WorkflowId;""",
            connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        return ToUtc(await cmd.ExecuteScalarAsync(cancellationToken));
    }

    /// <summary>
    /// Superusers who get this request: it was raised after they were made superuser. Requests raised
    /// before that stay with their own users only.
    /// </summary>
    private static IReadOnlyList<Guid> SuperusersForRequest(
        IReadOnlyList<(Guid UserId, DateTimeOffset? AssignedAt)> superusers,
        DateTimeOffset? requestCreatedAt)
    {
        if (superusers.Count == 0 || requestCreatedAt is not DateTimeOffset createdAt)
            return Array.Empty<Guid>();
        return superusers
            .Where(s => s.AssignedAt is DateTimeOffset assignedAt && createdAt >= assignedAt)
            .Select(s => s.UserId)
            .ToList();
    }

    private async Task<IReadOnlyList<Guid>> GetSuperusersForInstanceAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        NpgsqlConnection connection,
        CancellationToken cancellationToken)
    {
        var superusers = await GetSuperusersAsync(workflowId, cancellationToken);
        if (superusers.Count == 0)
            return Array.Empty<Guid>();

        var instancesTable = $"workflow.workflow_instances_{workflowId.ToString("N")[..8]}";
        if (!await TableExistsAsync(connection, instancesTable, cancellationToken))
            return Array.Empty<Guid>();

        await using var cmd = new NpgsqlCommand(
            $"SELECT created_at_utc FROM {instancesTable} WHERE id = @InstanceId;",
            connection);
        cmd.Parameters.AddWithValue("@InstanceId", workflowInstanceId);
        var value = await cmd.ExecuteScalarAsync(cancellationToken);
        return SuperusersForRequest(superusers, ToUtc(value));
    }

    private static DateTimeOffset? ToUtc(object? value) => value switch
    {
        DateTime dt => new DateTimeOffset(DateTime.SpecifyKind(dt, DateTimeKind.Utc)),
        DateTimeOffset dto => dto,
        _ => null,
    };

    private static async Task<bool> TableExistsAsync(
        NpgsqlConnection connection,
        string table,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("SELECT to_regclass(@Table) IS NOT NULL;", connection);
        cmd.Parameters.AddWithValue("@Table", table);
        return await cmd.ExecuteScalarAsync(cancellationToken) is true;
    }

    private static IReadOnlyList<Guid> WithUsers(IReadOnlyList<Guid> users, IReadOnlyList<Guid> extra)
    {
        if (extra.Count == 0)
            return users;
        var combined = users.ToList();
        foreach (var id in extra)
        {
            if (id != Guid.Empty && !combined.Contains(id))
                combined.Add(id);
        }
        return combined;
    }

    public async Task SyncTransactionRowAsync(
        Guid workflowId,
        int transactionRowId,
        CancellationToken cancellationToken = default,
        int? inboxAction = null,
        MailboxOwnerCopyKind ownerMailboxCopy = MailboxOwnerCopyKind.Inbox)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return;

        // Read (and cache) before opening: it uses its own connection, and a small tenant pool can't spare two.
        await GetSuperusersAsync(workflowId, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await SyncTransactionRowAsync(
            workflowId, transactionRowId, connection, formOverride: null, cancellationToken, inboxAction, ownerMailboxCopy);
    }

    private static readonly string[] AssigneeColumns = ["user_ids", "group_ids", "dynamic_user_ids"];

    /// <summary>
    /// Adds the assignee columns only when one is missing. Runs on every inbox list, so it must not
    /// issue ALTER TABLE each time: ALTER takes an ACCESS EXCLUSIVE lock even when the columns exist,
    /// which queues every other read of the transaction table behind any long-running query.
    /// The catalog check takes no table lock. Returns false when the transaction table does not exist.
    /// </summary>
    private static async Task<bool> EnsureAssigneeColumnsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        CancellationToken cancellationToken)
    {
        await using (var check = new NpgsqlCommand(
            """
            SELECT to_regclass(@Table) IS NOT NULL,
                   (SELECT COUNT(*)::int FROM pg_attribute
                    WHERE attrelid = to_regclass(@Table) AND attname = ANY(@Columns) AND NOT attisdropped)
            """,
            connection))
        {
            check.Parameters.AddWithValue("@Table", transactionTable);
            check.Parameters.AddWithValue("@Columns", AssigneeColumns);
            await using var reader = await check.ExecuteReaderAsync(cancellationToken);
            await reader.ReadAsync(cancellationToken);
            if (!reader.GetBoolean(0))
                return false;
            if (reader.GetInt32(1) == AssigneeColumns.Length)
                return true;
        }

        await using (var alter = new NpgsqlCommand(
            string.Concat(AssigneeColumns.Select(c => $"ALTER TABLE {transactionTable} ADD COLUMN IF NOT EXISTS {c} text NULL; ")),
            connection))
        {
            try
            {
                await alter.ExecuteNonQueryAsync(cancellationToken);
            }
            catch (PostgresException ex) when (ex.SqlState == "42P01")
            {
                return false;
            }
        }

        return true;
    }

    public async Task EnsureConfiguredAssigneesAsync(Guid workflowId, CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return;

        var suffix = workflowId.ToString("N")[..8];
        var transactionTable = $"workflow.transaction_{suffix}";
        // Before opening the connection, for the same reason as in SyncTransactionRowAsync.
        var superusers = await GetSuperusersAsync(workflowId, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        if (!await EnsureAssigneeColumnsAsync(connection, transactionTable, cancellationToken))
            return;

        var openRows = new List<(int Id, string? ActivityId, string? UserIds, DateTimeOffset? CreatedAt)>();
        var instancesTable = $"workflow.workflow_instances_{suffix}";
        var createdAtSql = await TableExistsAsync(connection, instancesTable, cancellationToken)
            ? $"(SELECT i.created_at_utc FROM {instancesTable} i WHERE i.id = t.workflow_instance_id)"
            : "NULL::timestamptz";
        // A row escalated to a group (group_ids holds its id) keeps the group's members, not the stage's users.
        // A Dynamic User row keeps the people from its own request.
        // Requests that already reached End are left alone: a step row left open there is history.
        var sql = $@"
SELECT t.id, t.activity_id, t.user_ids, {createdAtSql}
FROM {transactionTable} t
WHERE t.is_deleted = false
  AND t.action_status = 0
  AND UPPER(TRIM(COALESCE(t.stage_type, ''))) <> 'END'
  AND COALESCE(t.dynamic_user_ids, '') = ''
  AND COALESCE(t.group_ids, '') !~* '^[0-9a-f]{{8}}-[0-9a-f]{{4}}-'
  AND NOT EXISTS (
      SELECT 1
      FROM {transactionTable} e
      WHERE e.is_deleted = false
        AND e.workflow_instance_id = t.workflow_instance_id
        AND {WorkflowStepTransitionHelper.FinishedEndRowSql("e")}
  );";
        await using (var cmd = new NpgsqlCommand(sql, connection))
        await using (var reader = await cmd.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                openRows.Add((
                    reader.GetInt32(0),
                    reader.IsDBNull(1) ? null : reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : ToUtc(reader.GetValue(3))));
            }
        }

        var pending = new List<int>();
        var assigneesByActivity = new Dictionary<string, IReadOnlyList<Guid>>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in openRows)
        {
            var activityKey = row.ActivityId ?? string.Empty;
            if (!assigneesByActivity.TryGetValue(activityKey, out var assignees))
            {
                assignees = await ListStepAssigneeUserIdsAsync(connection, workflowId, row.ActivityId, cancellationToken);
                assigneesByActivity[activityKey] = assignees;
            }
            // Superusers join only requests raised after they were made superuser.
            var users = WithUsers(assignees, SuperusersForRequest(superusers, row.CreatedAt));

            // One user: the row's own assignee, nothing to add, unless user_ids still names someone
            // else (such as a superuser added to an older request).
            if (users.Count < 2 && ParseUserIds(row.UserIds).All(users.Contains))
                continue;

            var expected = string.Join(',', users.Select(id => id.ToString("D")));
            if (string.Equals(row.UserIds, expected, StringComparison.OrdinalIgnoreCase))
                continue;

            pending.Add(row.Id);
        }

        // Reuse this connection: asking the pool for a second one while holding it deadlocks a busy tenant.
        foreach (var rowId in pending)
            await SyncTransactionRowAsync(workflowId, rowId, connection, cancellationToken: cancellationToken);
    }

    private static IEnumerable<Guid> ParseUserIds(string? userIds) =>
        (userIds ?? string.Empty)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(raw => Guid.TryParse(raw, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty);

    public async Task SyncInstanceEndTransactionsAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return;

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await SyncInstanceEndTransactionsAsync(workflowId, workflowInstanceId, connection, formOverride: null, cancellationToken);
    }

    /// <summary>Sync using an existing open connection (same request/transaction).</summary>
    public async Task SyncTransactionRowAsync(
        Guid workflowId,
        int transactionRowId,
        NpgsqlConnection connection,
        MailboxFormSnapshot? formOverride = null,
        CancellationToken cancellationToken = default,
        int? inboxAction = null,
        MailboxOwnerCopyKind ownerMailboxCopy = MailboxOwnerCopyKind.Inbox)
    {
        await EnsureMailboxTablesOnOpenConnectionAsync(workflowId, connection, cancellationToken);
        await SyncTransactionRowCoreAsync(
            workflowId, transactionRowId, connection, formOverride, cancellationToken, inboxAction, ownerMailboxCopy);
    }

    public async Task SyncInstanceEndTransactionsAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        NpgsqlConnection connection,
        MailboxFormSnapshot? formOverride = null,
        CancellationToken cancellationToken = default)
    {
        await EnsureMailboxTablesOnOpenConnectionAsync(workflowId, connection, cancellationToken);

        var suffix = workflowId.ToString("N")[..8];
        var transactionTable = $"workflow.transaction_{suffix}";
        await SyncInstanceEndTransactionsCoreAsync(workflowId, workflowInstanceId, transactionTable, connection, formOverride, cancellationToken);
    }

    private async Task SyncInstanceEndTransactionsCoreAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        string transactionTable,
        NpgsqlConnection connection,
        MailboxFormSnapshot? formOverride,
        CancellationToken cancellationToken)
    {
        var ids = new List<int>();
        var sql = $@"
SELECT id
FROM {transactionTable}
WHERE workflow_instance_id = @WorkflowInstanceId AND is_deleted = false AND UPPER(TRIM(stage_type)) = @EndStageType
  AND COALESCE(TRIM(review), '') <> @ReinitiateReview;";
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            cmd.Parameters.AddWithValue("@EndStageType", EndStageType);
            cmd.Parameters.AddWithValue("@ReinitiateReview", WorkflowStepTransitionHelper.ReinitiateReview);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                ids.Add(reader.GetInt32(0));
        }

        foreach (var id in ids)
            await SyncTransactionRowCoreAsync(workflowId, id, connection, formOverride, cancellationToken, inboxAction: null);
    }

    private async Task SyncTransactionRowCoreAsync(
        Guid workflowId,
        int transactionRowId,
        NpgsqlConnection connection,
        MailboxFormSnapshot? formOverride,
        CancellationToken cancellationToken,
        int? inboxAction = null,
        MailboxOwnerCopyKind ownerMailboxCopy = MailboxOwnerCopyKind.Inbox)
    {
        var suffix = workflowId.ToString("N")[..8];
        var workflowIdCompact = workflowId.ToString("N");
        var workflowIdValue = workflowId.ToString("D");

        var transactionTable = $"workflow.transaction_{suffix}";
        var instancesTable = $"workflow.workflow_instances_{suffix}";

        var stateSql = $@"
SELECT
    t.workflow_instance_id,
    t.activity_id,
    t.transaction_guid,
    t.stage_type,
    t.action_status,
    t.is_deleted,
    t.activity_user_id,
    t.modified_by,
    t.created_by,
    t.review
FROM {transactionTable} t
WHERE t.id = @TransactionRowId;";

        Guid workflowInstanceId;
        string? activityId;
        Guid? transactionGuid;
        string? stageType;
        int actionStatus;
        bool isDeleted;
        Guid? activityUserId;
        Guid? modifiedByUserId;
        Guid? createdByUserId;
        string? rowReview;

        await using (var stateCmd = new NpgsqlCommand(stateSql, connection))
        {
            stateCmd.Parameters.AddWithValue("@TransactionRowId", transactionRowId);
            await using var reader = await stateCmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return;

            workflowInstanceId = reader.GetGuid(0);
            activityId = reader.IsDBNull(1) ? null : reader.GetString(1);
            transactionGuid = reader.IsDBNull(2) ? null : reader.GetGuid(2);
            stageType = reader.IsDBNull(3) ? null : reader.GetString(3);
            actionStatus = reader.GetInt32(4);
            isDeleted = reader.GetBoolean(5);
            activityUserId = reader.IsDBNull(6) ? null : reader.GetGuid(6);
            modifiedByUserId = reader.IsDBNull(7) ? null : reader.GetGuid(7);
            createdByUserId = reader.IsDBNull(8) ? null : reader.GetGuid(8);
            rowReview = reader.IsDBNull(9) ? null : reader.GetString(9);
        }

        var workflowInstanceIdStr = workflowInstanceId.ToString("D");
        var inboxTable = MailboxTable("inbox", suffix);
        var sentTable = MailboxTable("sent", suffix);
        var completedTable = MailboxTable("completed", suffix);

        // Forward re-sync deletes Sent by activity key — capture prior Sent watchers first
        // so earlier forwarders stay visible after a second Forward.
        List<string>? priorSentWatcherUserIds = null;
        if (ownerMailboxCopy == MailboxOwnerCopyKind.Sent)
        {
            priorSentWatcherUserIds = await ListSentMailboxUserIdsForInstanceAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                sentTable,
                cancellationToken);
        }

        // Snapshot before the activity-key delete. Completing a step removes the open
        // Inbox/Sent rows that still use this activity, so reading them afterwards misses
        // everyone who was involved.
        var isEnd = string.Equals(stageType?.Trim(), EndStageType, StringComparison.OrdinalIgnoreCase);
        List<string>? completedWatcherUserIds = null;
        if (isEnd && !isDeleted)
        {
            var mailboxWatchers = await ListMailboxUserIdsForInstanceAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                inboxTable,
                sentTable,
                cancellationToken);
            var participants = await ListTransactionParticipantUserIdsAsync(
                connection,
                transactionTable,
                workflowInstanceId,
                cancellationToken);
            var superusers = await GetSuperusersForInstanceAsync(
                workflowId, workflowInstanceId, connection, cancellationToken);
            completedWatcherUserIds = mailboxWatchers
                .Concat(participants)
                .Concat(superusers.Select(id => id.ToString("D")))
                .Where(id => !string.IsNullOrWhiteSpace(id))
                // The SLA system user (escalations) is not a person: no Completed copy for it.
                .Where(id => !Guid.TryParse(id, out var g) || g != WorkflowSlaBackgroundService.SystemUserId)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        await DeleteFromAllMailboxTablesByKeyAsync(
            connection,
            workflowIdValue,
            workflowIdCompact,
            workflowInstanceId,
            workflowInstanceIdStr,
            activityId,
            inboxTable,
            sentTable,
            completedTable,
            cancellationToken);

        if (isDeleted)
            return;

        // Workflow Connector: the request waits there for its sub-process and nobody acts on it.
        // Its row never makes an Inbox or Sent copy, and it must not clear anyone's Sent (the people
        // who moved the request there keep it in Sent). Only stale Inbox rows of the request go.
        if (string.Equals(stageType?.Trim(), WorkflowConnectorJson.BlockType, StringComparison.OrdinalIgnoreCase))
        {
            if (actionStatus == 0)
            {
                await DeleteMailboxRowsForInstanceAsync(
                    connection, workflowIdValue, workflowIdCompact, workflowInstanceId, workflowInstanceIdStr,
                    inboxTable, cancellationToken);
            }

            return;
        }

        // Re-initiated: this End row is history now and the request is running again, so it
        // leaves Completed. The next step's row puts it in the right inbox.
        if (isEnd && WorkflowStepTransitionHelper.IsReinitiateReview(rowReview))
        {
            await DeleteMailboxRowsForInstanceAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                completedTable,
                cancellationToken);
            return;
        }

        var targetTable = isEnd
            ? completedTable
            : actionStatus == 0
                ? inboxTable
                : sentTable;

        // MJB keeps each finished step in sent. Other workflows still drop sent when the ticket completes
        // and drop the actor's sent row when the same user receives the next inbox step.
        var keepMjbStages = workflowId == MjbUsAgent.WorkflowId;

        // Keep mailbox aligned with workflow state: no stale inbox after approve; no inbox/sent after complete.
        if (targetTable == sentTable)
            await DeleteMailboxRowsForInstanceAsync(connection, workflowIdValue, workflowIdCompact, workflowInstanceId, workflowInstanceIdStr, inboxTable, cancellationToken);
        else if (targetTable == completedTable)
        {
            await DeleteMailboxRowsForInstanceAsync(connection, workflowIdValue, workflowIdCompact, workflowInstanceId, workflowInstanceIdStr, inboxTable, cancellationToken);
            if (!keepMjbStages)
            {
                await DeleteMailboxRowsForInstanceAsync(connection, workflowIdValue, workflowIdCompact, workflowInstanceId, workflowInstanceIdStr, sentTable, cancellationToken);
            }
        }
        else
            await DeleteMailboxRowsForInstanceAsync(connection, workflowIdValue, workflowIdCompact, workflowInstanceId, workflowInstanceIdStr, inboxTable, cancellationToken);

        if (!keepMjbStages
            && targetTable == inboxTable
            && activityUserId is Guid assigneeId
            && assigneeId != Guid.Empty)
            await DeleteSentRowsForInstanceAndUserAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                sentTable,
                assigneeId,
                cancellationToken);

        // Share-file: clear owner's Sent when they stay on Inbox with the guest.
        // Forward (Sent copy): do not clear owner's Sent here — insert below recreates it.
        if (targetTable == inboxTable
            && modifiedByUserId is Guid shareOwnerId
            && shareOwnerId != Guid.Empty
            && activityUserId is Guid guestId
            && guestId != Guid.Empty
            && shareOwnerId != guestId
            && ownerMailboxCopy == MailboxOwnerCopyKind.Inbox)
        {
            await DeleteSentRowsForInstanceAndUserAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                sentTable,
                shareOwnerId,
                cancellationToken);
        }
        else if (targetTable == inboxTable
            && modifiedByUserId is Guid forwarderId
            && forwarderId != Guid.Empty
            && activityUserId is Guid assigneeOnly
            && assigneeOnly != Guid.Empty
            && forwarderId != assigneeOnly
            && ownerMailboxCopy == MailboxOwnerCopyKind.None)
        {
            // Explicit hide for forwarder (unused by Forward path; kept for share edge cases).
            await DeleteMailboxRowsForInstanceAndUserAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                inboxTable,
                forwarderId,
                cancellationToken);
            await DeleteMailboxRowsForInstanceAndUserAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                sentTable,
                forwarderId,
                cancellationToken);
        }

        var txIdStr = transactionGuid is { } g && g != Guid.Empty
            ? g.ToString("D")
            : transactionRowId.ToString();
        var extras = await ResolveMailboxExtraDataAsync(
            connection,
            suffix,
            workflowId,
            workflowInstanceId,
            formOverride,
            cancellationToken);

        var sourceSql = BuildMailboxSourceSelect(transactionTable, instancesTable);
        var resolvedAction = inboxAction == 0 ? 0 : 1;

        var insertSql = $@"
INSERT INTO {targetTable}
    (user_id, group_id, workflow_id, name, workflow_instance_id, reference_number, created_at_utc, started_at_utc, completed_at_utc, context,
     transaction_id, activity_id, rule_id, stage_type, stage, review,
     transaction_created_at, transaction_created_by, transaction_created_by_email,
     transaction_modified_at, transaction_modified_by, activity_user_email,
     repository_id, item_id, form_id, form_entry_id, form_data, ""action"")
{sourceSql};";

        await using (var insertCmd = new NpgsqlCommand(insertSql, connection))
        {
            insertCmd.Parameters.AddWithValue("@WorkflowGuid", workflowId);
            insertCmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
            insertCmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            insertCmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
            insertCmd.Parameters.AddWithValue("@TransactionRowId", transactionRowId);
            insertCmd.Parameters.AddWithValue("@TxGuidStr", txIdStr);
            insertCmd.Parameters.AddWithValue("@OverrideUserId", DBNull.Value);
            insertCmd.Parameters.AddWithValue("@Action", resolvedAction);
            insertCmd.Parameters.AddWithValue("@RepositoryId", (object?)extras.RepositoryId?.ToString("D") ?? DBNull.Value);
            insertCmd.Parameters.AddWithValue("@ItemId", (object?)extras.ItemId?.ToString("D") ?? DBNull.Value);
            insertCmd.Parameters.AddWithValue("@FormId", (object?)extras.FormId ?? DBNull.Value);
            insertCmd.Parameters.AddWithValue("@FormEntryId", (object?)extras.FormEntryId ?? DBNull.Value);
            insertCmd.Parameters.AddWithValue("@FormData", (object?)extras.FormData ?? DBNull.Value);
            await insertCmd.ExecuteNonQueryAsync(cancellationToken);
        }

        if (targetTable == inboxTable
            && modifiedByUserId is Guid ownerCcId
            && ownerCcId != Guid.Empty
            && activityUserId is Guid openAssigneeId
            && openAssigneeId != Guid.Empty
            && ownerCcId != openAssigneeId
            && ownerMailboxCopy != MailboxOwnerCopyKind.None)
        {
            var ownerTable = ownerMailboxCopy == MailboxOwnerCopyKind.Sent ? sentTable : inboxTable;
            var ownerAction = ownerMailboxCopy == MailboxOwnerCopyKind.Sent ? 0 : resolvedAction;

            if (ownerMailboxCopy == MailboxOwnerCopyKind.Sent)
            {
                await DeleteMailboxRowsForInstanceAndUserAsync(
                    connection,
                    workflowIdValue,
                    workflowIdCompact,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    inboxTable,
                    ownerCcId,
                    cancellationToken);
            }

            var ownerInsertSql = $@"
INSERT INTO {ownerTable}
    (user_id, group_id, workflow_id, name, workflow_instance_id, reference_number, created_at_utc, started_at_utc, completed_at_utc, context,
     transaction_id, activity_id, rule_id, stage_type, stage, review,
     transaction_created_at, transaction_created_by, transaction_created_by_email,
     transaction_modified_at, transaction_modified_by, activity_user_email,
     repository_id, item_id, form_id, form_entry_id, form_data, ""action"")
{sourceSql};";

            await using var ccCmd = new NpgsqlCommand(ownerInsertSql, connection);
            ccCmd.Parameters.AddWithValue("@WorkflowGuid", workflowId);
            ccCmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
            ccCmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            ccCmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
            ccCmd.Parameters.AddWithValue("@TransactionRowId", transactionRowId);
            ccCmd.Parameters.AddWithValue("@TxGuidStr", txIdStr);
            ccCmd.Parameters.AddWithValue("@OverrideUserId", ownerCcId.ToString("D"));
            ccCmd.Parameters.AddWithValue("@Action", ownerAction);
            ccCmd.Parameters.AddWithValue("@RepositoryId", (object?)extras.RepositoryId?.ToString("D") ?? DBNull.Value);
            ccCmd.Parameters.AddWithValue("@ItemId", (object?)extras.ItemId?.ToString("D") ?? DBNull.Value);
            ccCmd.Parameters.AddWithValue("@FormId", (object?)extras.FormId ?? DBNull.Value);
            ccCmd.Parameters.AddWithValue("@FormEntryId", (object?)extras.FormEntryId ?? DBNull.Value);
            ccCmd.Parameters.AddWithValue("@FormData", (object?)extras.FormData ?? DBNull.Value);
            await ccCmd.ExecuteNonQueryAsync(cancellationToken);
        }

        // Re-Forward: restore earlier forwarders' Sent copies (skip new assignee + current forwarder).
        if (targetTable == inboxTable
            && ownerMailboxCopy == MailboxOwnerCopyKind.Sent
            && priorSentWatcherUserIds is { Count: > 0 })
        {
            var assigneeUser = activityUserId?.ToString("D");
            var currentForwarder = modifiedByUserId?.ToString("D");
            foreach (var watcher in priorSentWatcherUserIds)
            {
                if (string.IsNullOrWhiteSpace(watcher))
                    continue;
                if (assigneeUser != null
                    && string.Equals(watcher, assigneeUser, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (currentForwarder != null
                    && string.Equals(watcher, currentForwarder, StringComparison.OrdinalIgnoreCase))
                    continue;

                await EnsureUserMailboxCopyAsync(
                    connection,
                    sentTable,
                    sourceSql,
                    workflowId,
                    workflowIdValue,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    transactionRowId,
                    txIdStr,
                    watcher,
                    action: 0,
                    extras,
                    cancellationToken);
            }
        }

        var stepUserIds = targetTable == inboxTable
            ? await ListGroupEscalationUserIdsAsync(connection, transactionTable, transactionRowId, cancellationToken)
                ?? await ListDynamicUserIdsAsync(connection, transactionTable, transactionRowId, cancellationToken)
                ?? await ListStepAssigneeUserIdsAsync(connection, workflowId, activityId, cancellationToken)
            : Array.Empty<Guid>();
        // Superusers share every open step with its own users (user_ids and an inbox row each).
        var superuserIds = targetTable == inboxTable
            ? await GetSuperusersForInstanceAsync(workflowId, workflowInstanceId, connection, cancellationToken)
            : Array.Empty<Guid>();
        var inboxUserIds = WithUsers(stepUserIds, superuserIds);
        if (inboxUserIds.Count > 0)
            await SetTransactionUserIdsAsync(connection, transactionTable, transactionRowId, inboxUserIds, cancellationToken);

        // Submitter/initiator is not the next assignee: remove from Inbox (Forward puts them on Sent above).
        // A user configured on the step stays on Inbox with the ticket.
        if (targetTable == inboxTable
            && createdByUserId is Guid submitterId
            && submitterId != Guid.Empty
            && activityUserId is Guid openUserId
            && openUserId != Guid.Empty
            && submitterId != openUserId
            && !inboxUserIds.Contains(submitterId))
        {
            await DeleteMailboxRowsForInstanceAndUserAsync(
                connection,
                workflowIdValue,
                workflowIdCompact,
                workflowInstanceId,
                workflowInstanceIdStr,
                inboxTable,
                submitterId,
                cancellationToken);

            // If submitter is the forwarder, they already got Sent via ownerMailboxCopy.Sent.
            // If not, and they have no Sent copy yet, keep visibility on Sent.
            if (ownerMailboxCopy != MailboxOwnerCopyKind.Sent
                || modifiedByUserId != submitterId)
            {
                await EnsureUserMailboxCopyAsync(
                    connection,
                    sentTable,
                    sourceSql,
                    workflowId,
                    workflowIdValue,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    transactionRowId,
                    txIdStr,
                    submitterId.ToString("D"),
                    action: 0,
                    extras,
                    cancellationToken);
            }
        }

        if (targetTable == inboxTable && stepUserIds.Count > 1)
        {
            var primaryUserId = activityUserId ?? Guid.Empty;
            foreach (var stepUserId in stepUserIds)
            {
                if (stepUserId == Guid.Empty || stepUserId == primaryUserId)
                    continue;

                if (!keepMjbStages)
                {
                    await DeleteSentRowsForInstanceAndUserAsync(
                        connection,
                        workflowIdValue,
                        workflowIdCompact,
                        workflowInstanceId,
                        workflowInstanceIdStr,
                        sentTable,
                        stepUserId,
                        cancellationToken);
                }

                await EnsureUserMailboxCopyAsync(
                    connection,
                    inboxTable,
                    sourceSql,
                    workflowId,
                    workflowIdValue,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    transactionRowId,
                    txIdStr,
                    stepUserId.ToString("D"),
                    resolvedAction,
                    extras,
                    cancellationToken);
            }
        }

        // Superusers: the same inbox row as the stage's users, on every open step.
        if (targetTable == inboxTable && superuserIds.Count > 0)
        {
            var primaryUserId = activityUserId ?? Guid.Empty;
            foreach (var superuserId in superuserIds)
            {
                if (superuserId == Guid.Empty
                    || superuserId == primaryUserId
                    || (stepUserIds.Count > 1 && stepUserIds.Contains(superuserId)))
                    continue;

                if (!keepMjbStages)
                {
                    await DeleteSentRowsForInstanceAndUserAsync(
                        connection,
                        workflowIdValue,
                        workflowIdCompact,
                        workflowInstanceId,
                        workflowInstanceIdStr,
                        sentTable,
                        superuserId,
                        cancellationToken);
                }

                await EnsureUserMailboxCopyAsync(
                    connection,
                    inboxTable,
                    sourceSql,
                    workflowId,
                    workflowIdValue,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    transactionRowId,
                    txIdStr,
                    superuserId.ToString("D"),
                    resolvedAction,
                    extras,
                    cancellationToken);
            }
        }

        // After Submit (open step → Sent): keep forwarder on Sent until Completed.
        if (targetTable == sentTable
            && modifiedByUserId is Guid priorActorId
            && priorActorId != Guid.Empty
            && activityUserId is Guid completerId
            && completerId != Guid.Empty
            && priorActorId != completerId)
        {
            await EnsureUserMailboxCopyAsync(
                connection,
                sentTable,
                sourceSql,
                workflowId,
                workflowIdValue,
                workflowInstanceId,
                workflowInstanceIdStr,
                transactionRowId,
                txIdStr,
                priorActorId.ToString("D"),
                action: 0,
                extras,
                cancellationToken);
        }

        // Completed: restore every prior Inbox/Sent watcher onto Completed.
        if (targetTable == completedTable && completedWatcherUserIds is { Count: > 0 })
        {
            var primaryUser = activityUserId?.ToString("D");
            foreach (var watcher in completedWatcherUserIds)
            {
                if (string.IsNullOrWhiteSpace(watcher))
                    continue;
                if (primaryUser != null
                    && string.Equals(watcher, primaryUser, StringComparison.OrdinalIgnoreCase))
                    continue;

                await EnsureUserMailboxCopyAsync(
                    connection,
                    completedTable,
                    sourceSql,
                    workflowId,
                    workflowIdValue,
                    workflowInstanceId,
                    workflowInstanceIdStr,
                    transactionRowId,
                    txIdStr,
                    watcher,
                    action: 0,
                    extras,
                    cancellationToken);
            }
        }
    }

    /// <summary>
    /// The members on a transaction that an SLA escalated to a group (<c>group_ids</c> = the group's id,
    /// <c>user_ids</c> = its members). Null for any other transaction (legacy numeric group ids included).
    /// </summary>
    private static async Task<IReadOnlyList<Guid>?> ListGroupEscalationUserIdsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionRowId,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            $"SELECT group_ids, user_ids FROM {transactionTable} WHERE id = @Id;",
            connection);
        cmd.Parameters.AddWithValue("@Id", transactionRowId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken) || reader.IsDBNull(0) || reader.IsDBNull(1))
            return null;
        if (!Guid.TryParse(reader.GetString(0).Trim(), out _))
            return null;

        return reader.GetString(1)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(v => Guid.TryParse(v, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToList();
    }

    /// <summary>
    /// The people a Dynamic User stage resolved to for this request (<c>dynamic_user_ids</c>). Null for any other row.
    /// Read through to_jsonb so transaction tables that never used Dynamic User need no new column.
    /// </summary>
    internal static async Task<IReadOnlyList<Guid>?> ListDynamicUserIdsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionRowId,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            $"SELECT to_jsonb(t) ->> 'dynamic_user_ids' FROM {transactionTable} t WHERE t.id = @Id;",
            connection);
        cmd.Parameters.AddWithValue("@Id", transactionRowId);
        if (await cmd.ExecuteScalarAsync(cancellationToken) is not string csv || string.IsNullOrWhiteSpace(csv))
            return null;

        var users = csv
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(v => Guid.TryParse(v, out var id) ? id : Guid.Empty)
            .Where(id => id != Guid.Empty)
            .Distinct()
            .ToList();
        return users.Count > 0 ? users : null;
    }

    internal static async Task SetDynamicUserIdsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionRowId,
        IReadOnlyList<Guid> userIds,
        CancellationToken cancellationToken)
    {
        var sql = $@"
ALTER TABLE {transactionTable} ADD COLUMN IF NOT EXISTS dynamic_user_ids text NULL;
UPDATE {transactionTable} SET dynamic_user_ids = @UserIds WHERE id = @Id;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@UserIds", string.Join(',', userIds.Select(id => id.ToString("D"))));
        cmd.Parameters.AddWithValue("@Id", transactionRowId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Forward on a Dynamic User row: the recipient takes the forwarder's place among the row's people.</summary>
    internal static async Task ReplaceDynamicUserAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionRowId,
        Guid forwardedByUserId,
        Guid? previousAssigneeUserId,
        Guid forwardedToUserId,
        CancellationToken cancellationToken)
    {
        var users = await ListDynamicUserIdsAsync(connection, transactionTable, transactionRowId, cancellationToken);
        if (users == null)
            return;

        var replaced = users.Contains(forwardedByUserId) ? forwardedByUserId : previousAssigneeUserId;
        var updated = users
            .Select(id => id == replaced ? forwardedToUserId : id)
            .Append(forwardedToUserId)
            .Distinct()
            .ToList();
        await SetDynamicUserIdsAsync(connection, transactionTable, transactionRowId, updated, cancellationToken);
    }

    private static async Task<IReadOnlyList<Guid>> ListStepAssigneeUserIdsAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        string? activityId,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(activityId))
            return Array.Empty<Guid>();

        const string sql = """
            SELECT "ApproversJson", "AssignedToUserId"
            FROM workflow."WorkflowSteps"
            WHERE "WorkflowId" = @WorkflowId
              AND (
                "ActivityId" = @ActivityId
                OR "Id"::text = @ActivityId
              )
            LIMIT 1
            """;

        string? approversJson = null;
        Guid? assignedToUserId = null;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
            cmd.Parameters.AddWithValue("@ActivityId", activityId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return Array.Empty<Guid>();

            approversJson = reader.IsDBNull(0) ? null : reader.GetString(0);
            assignedToUserId = reader.IsDBNull(1) ? null : reader.GetGuid(1);
        }

        var users = new List<Guid>();
        if (!string.IsNullOrWhiteSpace(approversJson))
        {
            try
            {
                var strings = JsonSerializer.Deserialize<string[]>(approversJson);
                if (strings != null)
                {
                    foreach (var value in strings)
                    {
                        if (Guid.TryParse(value, out var userId) && userId != Guid.Empty && !users.Contains(userId))
                            users.Add(userId);
                    }
                    if (strings.Contains(WorkflowStep.AllUsersApprover))
                    {
                        foreach (var member in await WorkflowAllUsers.ListAsync(connection, workflowId, cancellationToken))
                        {
                            if (!users.Contains(member))
                                users.Add(member);
                        }
                    }
                    // Stage groups ("group:{id}"): their members right now, so membership changes apply on the next sync.
                    foreach (var value in strings)
                    {
                        if (value == null
                            || !value.StartsWith(WorkflowStep.GroupApproverPrefix, StringComparison.OrdinalIgnoreCase)
                            || !Guid.TryParse(value[WorkflowStep.GroupApproverPrefix.Length..], out var groupId))
                            continue;
                        foreach (var member in await WorkflowSlaGroupEscalation.ListMembersAsync(connection, groupId, cancellationToken))
                        {
                            if (!users.Contains(member))
                                users.Add(member);
                        }
                    }
                }
            }
            catch (JsonException)
            {
                // Step JSON is not a user-id array; fall back to the single assignee.
            }
        }

        if (users.Count == 0 && assignedToUserId is Guid single && single != Guid.Empty)
            users.Add(single);

        return users;
    }

    private static async Task SetTransactionUserIdsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionRowId,
        IReadOnlyList<Guid> userIds,
        CancellationToken cancellationToken)
    {
        var csv = string.Join(',', userIds.Select(id => id.ToString("D")));
        var sql = $@"
ALTER TABLE {transactionTable} ADD COLUMN IF NOT EXISTS user_ids text NULL;
UPDATE {transactionTable} SET user_ids = @UserIds WHERE id = @Id;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@UserIds", csv);
        cmd.Parameters.AddWithValue("@Id", transactionRowId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task EnsureUserMailboxCopyAsync(
        NpgsqlConnection connection,
        string tableFull,
        string sourceSql,
        Guid workflowId,
        string workflowIdValue,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        int transactionRowId,
        string txIdStr,
        string overrideUserId,
        int action,
        MailboxExtraData extras,
        CancellationToken cancellationToken)
    {
        var insertSql = $@"
INSERT INTO {tableFull}
    (user_id, group_id, workflow_id, name, workflow_instance_id, reference_number, created_at_utc, started_at_utc, completed_at_utc, context,
     transaction_id, activity_id, rule_id, stage_type, stage, review,
     transaction_created_at, transaction_created_by, transaction_created_by_email,
     transaction_modified_at, transaction_modified_by, activity_user_email,
     repository_id, item_id, form_id, form_entry_id, form_data, ""action"")
{sourceSql};";

        await using var cmd = new NpgsqlCommand(insertSql, connection);
        cmd.Parameters.AddWithValue("@WorkflowGuid", workflowId);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        cmd.Parameters.AddWithValue("@TransactionRowId", transactionRowId);
        cmd.Parameters.AddWithValue("@TxGuidStr", txIdStr);
        cmd.Parameters.AddWithValue("@OverrideUserId", overrideUserId);
        cmd.Parameters.AddWithValue("@Action", action);
        cmd.Parameters.AddWithValue("@RepositoryId", (object?)extras.RepositoryId?.ToString("D") ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@ItemId", (object?)extras.ItemId?.ToString("D") ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@FormId", (object?)extras.FormId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@FormEntryId", (object?)extras.FormEntryId ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@FormData", (object?)extras.FormData ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<List<string>> ListSentMailboxUserIdsForInstanceAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string sentTable,
        CancellationToken cancellationToken)
    {
        var sql = $"""
SELECT DISTINCT user_id
FROM {sentTable}
WHERE (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
  AND {InstanceIdMatchSql}
  AND user_id IS NOT NULL
  AND BTRIM(user_id) <> '';
""";
        var list = new List<string>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowTableKey);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!reader.IsDBNull(0))
                list.Add(reader.GetString(0));
        }

        return list;
    }

    private static async Task<List<string>> ListMailboxUserIdsForInstanceAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string inboxTable,
        string sentTable,
        CancellationToken cancellationToken)
    {
        var sql = $"""
SELECT DISTINCT user_id
FROM (
    SELECT user_id FROM {inboxTable}
    WHERE (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
      AND {InstanceIdMatchSql}
    UNION
    SELECT user_id FROM {sentTable}
    WHERE (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
      AND {InstanceIdMatchSql}
) u
WHERE user_id IS NOT NULL AND BTRIM(user_id) <> '';
""";
        var users = new List<string>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowTableKey);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!reader.IsDBNull(0))
                users.Add(reader.GetString(0));
        }

        return users;
    }

    /// <summary>Everyone who created, updated, or was assigned on any transaction for this ticket.</summary>
    private static async Task<List<string>> ListTransactionParticipantUserIdsAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var sql = $"""
SELECT DISTINCT uid
FROM (
    SELECT created_by::text AS uid
    FROM {transactionTable}
    WHERE workflow_instance_id = @WorkflowInstanceId AND is_deleted = false
    UNION
    SELECT modified_by::text
    FROM {transactionTable}
    WHERE workflow_instance_id = @WorkflowInstanceId AND is_deleted = false
    UNION
    SELECT activity_user_id::text
    FROM {transactionTable}
    WHERE workflow_instance_id = @WorkflowInstanceId AND is_deleted = false
) s
WHERE uid IS NOT NULL AND BTRIM(uid) <> '' AND uid <> '00000000-0000-0000-0000-000000000000';
""";
        var users = new List<string>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (!reader.IsDBNull(0))
                users.Add(reader.GetString(0));
        }

        return users;
    }

    private static string BuildMailboxSourceSelect(string transactionTable, string instancesTable)
    {
        return $@"
    SELECT
        COALESCE(@OverrideUserId, t.activity_user_id::text) AS user_id,
        t.activity_group_id AS group_id,
        @WorkflowIdValue AS workflow_id,
        w.""Name"" AS name,
        @WorkflowInstanceIdStr AS workflow_instance_id,
        wi.reference_number AS reference_number,
        wi.created_at_utc AS created_at_utc,
        wi.started_at_utc AS started_at_utc,
        wi.completed_at_utc AS completed_at_utc,
        wi.context AS context,
        @TxGuidStr AS transaction_id,
        t.activity_id AS activity_id,
        t.rule_id AS rule_id,
        t.stage_type AS stage_type,
        t.stage_name AS stage,
        t.review AS review,
        t.created_at AS transaction_created_at,
        t.created_by::text AS transaction_created_by,
        cu.""Email"" AS transaction_created_by_email,
        t.modified_at AS transaction_modified_at,
        t.modified_by::text AS transaction_modified_by,
        au.""Email"" AS activity_user_email,
        @RepositoryId AS repository_id,
        @ItemId AS item_id,
        @FormId AS form_id,
        @FormEntryId AS form_entry_id,
        @FormData AS form_data,
        @Action AS ""action""
    FROM {transactionTable} t
    INNER JOIN {instancesTable} wi ON wi.id = t.workflow_instance_id
    LEFT JOIN workflow.""Workflows"" w ON w.""Id"" = @WorkflowGuid AND w.""IsDeleted"" = false
    LEFT JOIN users.""Users"" cu ON cu.""Id"" = t.created_by AND cu.""IsDeleted"" = false
    LEFT JOIN users.""Users"" au ON au.""Id"" = CASE
        WHEN NULLIF(BTRIM(COALESCE(@OverrideUserId::text, '')), '') IS NOT NULL
             AND BTRIM(@OverrideUserId::text) ~ '{UuidGuard}'
            THEN BTRIM(@OverrideUserId::text)::uuid
        ELSE t.activity_user_id
    END AND au.""IsDeleted"" = false
    WHERE t.id = @TransactionRowId AND t.is_deleted = false";
    }

    /// <summary>
    /// Removes any existing mailbox row for the same workflow + instance + activity (all three tables).
    /// </summary>
    private static async Task DeleteFromAllMailboxTablesByKeyAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string? activityId,
        string inboxTable,
        string sentTable,
        string completedTable,
        CancellationToken cancellationToken)
    {
        var keyPredicate = $"""
            (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
            AND {InstanceIdMatchSql}
            AND (
                (@ActivityId IS NULL AND (activity_id IS NULL OR TRIM(activity_id) = ''))
                OR TRIM(activity_id) = TRIM(@ActivityId)
            )
            """;

        var sql = $@"
DELETE FROM {inboxTable} WHERE {keyPredicate};
DELETE FROM {sentTable} WHERE {keyPredicate};
DELETE FROM {completedTable} WHERE {keyPredicate};";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowTableKey);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        // Explicit NpgsqlDbType.Varchar (not AddWithValue): @ActivityId is also used in a bare
        // "@ActivityId IS NULL" test with no column context at that node, and Postgres can
        // fail to infer the parameter's type from the other, typed usage (TRIM(@ActivityId))
        // alone -- confirmed empirically elsewhere in this migration (42P08 "could not
        // determine data type of parameter"), so this is typed defensively up front.
        cmd.Parameters.Add(new NpgsqlParameter("ActivityId", NpgsqlDbType.Varchar)
        {
            Value = (object?)activityId ?? DBNull.Value
        });
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Removes all mailbox rows for a workflow instance in one table (any activity).</summary>
    private static async Task DeleteMailboxRowsForInstanceAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string tableFull,
        CancellationToken cancellationToken)
    {
        var instancePredicate = $"""
            (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
            AND {InstanceIdMatchSql}
            """;

        var sql = $"DELETE FROM {tableFull} WHERE {instancePredicate};";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowTableKey);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>Self-assign: remove sent row when the same user receives the instance back in inbox.</summary>
    private static async Task DeleteSentRowsForInstanceAndUserAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string sentTable,
        Guid assigneeUserId,
        CancellationToken cancellationToken)
    {
        await DeleteMailboxRowsForInstanceAndUserAsync(
            connection,
            workflowIdValue,
            workflowTableKey,
            workflowInstanceId,
            workflowInstanceIdStr,
            sentTable,
            assigneeUserId,
            cancellationToken);
    }

    private static async Task DeleteMailboxRowsForInstanceAndUserAsync(
        NpgsqlConnection connection,
        string workflowIdValue,
        string workflowTableKey,
        Guid workflowInstanceId,
        string workflowInstanceIdStr,
        string tableFull,
        Guid userId,
        CancellationToken cancellationToken)
    {
        var predicate = $"""
            (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
            AND {InstanceIdMatchSql}
            AND (
                user_id = @AssigneeUserId
                OR {TryCastUuid("user_id")} = @AssigneeUserGuid
            )
            """;

        var sql = $"DELETE FROM {tableFull} WHERE {predicate};";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
        cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowTableKey);
        cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", workflowInstanceIdStr);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@AssigneeUserId", userId.ToString("D"));
        cmd.Parameters.AddWithValue("@AssigneeUserGuid", userId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static string MailboxTable(string prefix, string tableSuffix) =>
        $"workflow.{prefix}_{tableSuffix}";

    private static async Task<MailboxExtraData> ResolveMailboxExtraDataAsync(
        NpgsqlConnection connection,
        string suffix,
        Guid workflowId,
        Guid workflowInstanceId,
        MailboxFormSnapshot? formOverride,
        CancellationToken cancellationToken)
    {
        var attachmentTable = $"workflow.workflow_attachments_{suffix}";
        var processFormTable = $"workflow.process_form_{suffix}";

        Guid? repositoryId = null;
        Guid? itemId = null;
        string? formId = null;
        string? formEntryId = null;
        string? formData = null;

        var attachmentSql = $@"
SELECT
    repository_id,
    item_id,
    form_json_id
FROM {attachmentTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
ORDER BY COALESCE(modified_at_utc, created_at_utc) DESC, created_at_utc DESC
LIMIT 1;";

        await using (var attachmentCmd = new NpgsqlCommand(attachmentSql, connection))
        {
            attachmentCmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            await using var reader = await attachmentCmd.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                repositoryId = ReadGuidOrNull(reader, 0);
                itemId = ReadGuidOrNull(reader, 1);
                formId = reader.IsDBNull(2) ? null : reader.GetString(2);
            }
        }

        var processFormSql = $@"
SELECT
    w_form_id,
    form_entry_id
FROM {processFormTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
ORDER BY id DESC
LIMIT 1;";

        await using (var processCmd = new NpgsqlCommand(processFormSql, connection))
        {
            processCmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            await using var reader = await processCmd.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                // process_form.w_form_id is the authoritative form identifier for FormEntryId rows.
                formId = reader.IsDBNull(0) ? null : Convert.ToString(reader.GetValue(0));
                formEntryId = reader.IsDBNull(1) ? null : Convert.ToString(reader.GetValue(1));
            }
        }

        if (string.IsNullOrWhiteSpace(formId))
            formId = await ResolveWorkflowFormIdAsync(connection, workflowId, cancellationToken);

        if (formOverride != null)
        {
            if (!string.IsNullOrWhiteSpace(formOverride.FormId))
                formId = formOverride.FormId.Trim();
            if (formOverride.FormEntryId is { } overrideEntryId && overrideEntryId != Guid.Empty)
                formEntryId = overrideEntryId.ToString("D");
            if (!string.IsNullOrWhiteSpace(formOverride.FormDataJson))
                formData = formOverride.FormDataJson;
        }

        if (string.IsNullOrWhiteSpace(formData)
            && !string.IsNullOrWhiteSpace(formId)
            && !string.IsNullOrWhiteSpace(formEntryId)
            && Guid.TryParse(formEntryId, out var entryId)
            && entryId != Guid.Empty)
        {
            formData = await WorkflowEzfbFormDataLoader.LoadFormDataJsonAsync(
                connection, formId!, entryId, cancellationToken);
        }

        return new MailboxExtraData(repositoryId, itemId, formId, formEntryId, formData);
    }

    // LoadFormDataJsonAsync moved to WorkflowEzfbFormDataLoader (correct wFormId + ezfb column resolution).

    private static Guid? ReadGuidOrNull(NpgsqlDataReader reader, int index)
    {
        if (reader.IsDBNull(index))
            return null;

        var value = reader.GetValue(index);
        return value switch
        {
            Guid guid => guid,
            string text when Guid.TryParse(text, out var parsed) => parsed,
            _ => null
        };
    }

    private static async Task<string?> ResolveWorkflowFormIdAsync(
        NpgsqlConnection connection,
        Guid workflowId,
        CancellationToken cancellationToken)
    {
        const string sql = """
SELECT "FormId"
FROM workflow."Workflows"
WHERE "Id" = @WorkflowId AND "IsDeleted" = false;
""";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowId", workflowId);
        var value = await cmd.ExecuteScalarAsync(cancellationToken);
        return value == null || value == DBNull.Value ? null : Convert.ToString(value)?.Trim();
    }

    private async Task EnsureMailboxTablesOnOpenConnectionAsync(
        Guid workflowId,
        NpgsqlConnection connection,
        CancellationToken cancellationToken)
    {
        if (_tableCreator is WorkflowTableCreator creator)
        {
            await creator.EnsureLegacyMailboxTablesAsync(workflowId, connection, cancellationToken);
            return;
        }

        var connectionString = _tenantContext.ConnectionString;
        if (!string.IsNullOrWhiteSpace(connectionString))
            await _tableCreator.EnsureLegacyMailboxTablesAsync(workflowId, connectionString, cancellationToken);
    }

    public async Task PropagateInstanceFormDataAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        MailboxFormSnapshot formData,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(formData.FormDataJson)
            && (string.IsNullOrWhiteSpace(formData.FormId)
                || formData.FormEntryId is not { } missingEntry
                || missingEntry == Guid.Empty))
            return;

        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return;

        await _tableCreator.EnsureLegacyMailboxTablesAsync(workflowId, connectionString, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var suffix = workflowId.ToString("N")[..8];
        var workflowIdValue = workflowId.ToString("D");
        var workflowIdCompact = workflowId.ToString("N");
        var instanceStr = workflowInstanceId.ToString("D");

        var formId = formData.FormId?.Trim();
        var formEntryId = formData.FormEntryId is { } entry && entry != Guid.Empty
            ? entry.ToString("D")
            : null;
        var formDataJson = formData.FormDataJson;

        if (string.IsNullOrWhiteSpace(formId) || string.IsNullOrWhiteSpace(formEntryId))
        {
            var process = await ReadProcessFormIdentityAsync(connection, suffix, workflowInstanceId, cancellationToken);
            if (process != null)
            {
                formId = string.IsNullOrWhiteSpace(formId) ? process.Value.FormId : formId;
                formEntryId ??= process.Value.FormEntryId?.ToString("D");
            }
        }

        if (string.IsNullOrWhiteSpace(formId))
            return;

        if (string.IsNullOrWhiteSpace(formDataJson)
            && !string.IsNullOrWhiteSpace(formEntryId)
            && Guid.TryParse(formEntryId, out var entryGuid)
            && entryGuid != Guid.Empty)
        {
            formDataJson = await WorkflowEzfbFormDataLoader.LoadFormDataJsonAsync(
                connection, formId, entryGuid, cancellationToken);
        }

        if (string.IsNullOrWhiteSpace(formDataJson))
            return;

        foreach (var prefix in new[] { "inbox", "sent", "completed" })
        {
            var table = MailboxTable(prefix, suffix);
            var sql = string.IsNullOrWhiteSpace(formEntryId)
                ? $@"
UPDATE {table}
SET form_id = @FormId,
    form_data = @FormData
WHERE (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
  AND {InstanceIdMatchSql};"
                : $@"
UPDATE {table}
SET form_id = @FormId,
    form_entry_id = @FormEntryId,
    form_data = @FormData
WHERE (workflow_id = @WorkflowIdValue OR workflow_id = @WorkflowTableKey)
  AND {InstanceIdMatchSql};";

            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@FormId", formId);
            if (!string.IsNullOrWhiteSpace(formEntryId))
                cmd.Parameters.AddWithValue("@FormEntryId", formEntryId);
            cmd.Parameters.AddWithValue("@FormData", formDataJson);
            cmd.Parameters.AddWithValue("@WorkflowIdValue", workflowIdValue);
            cmd.Parameters.AddWithValue("@WorkflowTableKey", workflowIdCompact);
            cmd.Parameters.AddWithValue("@WorkflowInstanceIdStr", instanceStr);
            cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);

            var rows = await cmd.ExecuteNonQueryAsync(cancellationToken);
            if (rows > 0)
            {
                _logger.LogDebug(
                    "Propagated formData to {Count} row(s) in {Table} for instance {InstanceId}.",
                    rows,
                    table,
                    workflowInstanceId);
            }
        }
    }

    public async Task<(string? FormId, Guid? FormEntryId)?> TryGetProcessFormIdentityAsync(
        Guid workflowId,
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrWhiteSpace(connectionString))
            return null;

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        var suffix = workflowId.ToString("N")[..8];
        return await ReadProcessFormIdentityAsync(connection, suffix, workflowInstanceId, cancellationToken);
    }

    private static async Task<(string? FormId, Guid? FormEntryId)?> ReadProcessFormIdentityAsync(
        NpgsqlConnection connection,
        string suffix,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var processFormTable = $"workflow.process_form_{suffix}";
        var sql = $@"
SELECT
    w_form_id,
    form_entry_id
FROM {processFormTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
ORDER BY id DESC
LIMIT 1;";

        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;

            var formId = reader.IsDBNull(0) ? null : Convert.ToString(reader.GetValue(0));
            Guid? formEntryId = null;
            if (!reader.IsDBNull(1))
            {
                var raw = Convert.ToString(reader.GetValue(1));
                if (Guid.TryParse(raw, out var parsed) && parsed != Guid.Empty)
                    formEntryId = parsed;
            }

            if (string.IsNullOrWhiteSpace(formId) && formEntryId is null)
                return null;

            return (string.IsNullOrWhiteSpace(formId) ? null : formId.Trim(), formEntryId);
        }
        catch (PostgresException)
        {
            return null;
        }
    }
}
