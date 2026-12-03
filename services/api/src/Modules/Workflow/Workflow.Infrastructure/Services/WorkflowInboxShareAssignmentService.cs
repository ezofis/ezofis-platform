using Npgsql;
using Microsoft.Extensions.Logging;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

public sealed class WorkflowInboxShareAssignmentService : IWorkflowInboxShareAssignmentService
{
    private const string EndStageType = "END";
    private const int ActionStatusOpen = 0;

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowRepository _repository;
    private readonly IWorkflowTableCreator _tableCreator;
    private readonly IWorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IWorkflowSecurityService _workflowSecurity;
    private readonly IUnitOfWork _unitOfWork;
    private readonly ILogger<WorkflowInboxShareAssignmentService> _logger;

    public WorkflowInboxShareAssignmentService(
        ITenantContext tenantContext,
        IWorkflowRepository repository,
        IWorkflowTableCreator tableCreator,
        IWorkflowLegacyMailboxSyncService mailboxSync,
        IWorkflowSecurityService workflowSecurity,
        IUnitOfWork unitOfWork,
        ILogger<WorkflowInboxShareAssignmentService> logger)
    {
        _tenantContext = tenantContext;
        _repository = repository;
        _tableCreator = tableCreator;
        _mailboxSync = mailboxSync;
        _workflowSecurity = workflowSecurity;
        _unitOfWork = unitOfWork;
        _logger = logger;
    }

    public async Task<WorkflowInboxShareAssignmentResult> AssignOpenInboxToUserAsync(
        Guid workflowInstanceId,
        Guid guestUserId,
        Guid modifiedByUserId,
        int action = 1,
        CancellationToken cancellationToken = default)
    {
        if (guestUserId == Guid.Empty)
            throw new ArgumentException("Guest user id is required.", nameof(guestUserId));
        if (modifiedByUserId == Guid.Empty)
            throw new ArgumentException("Modified by user id is required.", nameof(modifiedByUserId));

        var inboxAction = action == 0 ? 0 : 1;

        var instance = await _repository.GetInstanceByIdAsync(workflowInstanceId, cancellationToken)
            ?? throw new InvalidOperationException("Workflow instance not found.");

        if (instance.Status is WorkflowInstanceStatus.Completed or WorkflowInstanceStatus.Cancelled)
            throw new InvalidOperationException("Cannot assign inbox for a completed or cancelled workflow.");

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        var workflowId = instance.WorkflowId;
        await _tableCreator.EnsureLegacyTransactionTableAsync(workflowId, connectionString, cancellationToken);
        await _tableCreator.EnsureLegacyMailboxTablesAsync(workflowId, connectionString, cancellationToken);

        var suffix = workflowId.ToString("N")[..8];
        var transactionTable = $"workflow.transaction_{suffix}";

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var openTransaction = await FindOpenTransactionAsync(
            connection, transactionTable, workflowInstanceId, cancellationToken);

        if (openTransaction == null)
        {
            _logger.LogWarning(
                "No open inbox transaction for workflow instance {InstanceId}; guest {GuestUserId} not assigned.",
                workflowInstanceId,
                guestUserId);
            return new WorkflowInboxShareAssignmentResult(
                workflowId, workflowInstanceId, 0, null, guestUserId, InboxAssigned: false);
        }

        await UpdateTransactionAssigneeAsync(
            connection,
            transactionTable,
            openTransaction.Value.TransactionId,
            guestUserId,
            modifiedByUserId,
            cancellationToken);

        instance.Reassign(guestUserId);
        await _repository.UpdateInstanceAsync(instance, cancellationToken);
        await _unitOfWork.SaveChangesAsync(cancellationToken);

        // Same as Forward / next-step assignees: the recipient must be granted the workflow,
        // or the inbox (All Workflows) drops it and the ticket's workflow loads as not found.
        await _workflowSecurity.EnsureUserWorkflowAccessAsync(
            workflowId,
            guestUserId,
            modifiedByUserId,
            cancellationToken);

        await _mailboxSync.SyncTransactionRowAsync(
            workflowId,
            openTransaction.Value.TransactionId,
            cancellationToken,
            inboxAction);

        return new WorkflowInboxShareAssignmentResult(
            workflowId,
            workflowInstanceId,
            openTransaction.Value.TransactionId,
            openTransaction.Value.ActivityId,
            guestUserId,
            InboxAssigned: true);
    }

    public async Task<bool> UpdateOpenInboxActionAsync(
        Guid workflowInstanceId,
        Guid userId,
        int action,
        CancellationToken cancellationToken = default)
    {
        var held = await FindOpenTransactionHeldByAsync(workflowInstanceId, userId, cancellationToken);
        if (held == null)
        {
            _logger.LogWarning(
                "Share access changed to {Action} but user {UserId} does not hold the open task of instance {InstanceId}; inbox row not updated.",
                action,
                userId,
                workflowInstanceId);
            return false;
        }

        await _mailboxSync.SyncTransactionRowAsync(
            held.Value.WorkflowId,
            held.Value.TransactionId,
            cancellationToken,
            action == 0 ? 0 : 1);
        _logger.LogInformation(
            "Share access changed to {Action}: inbox row of user {UserId} re-synced for instance {InstanceId}.",
            action,
            userId,
            workflowInstanceId);
        return true;
    }

    public async Task<bool> ReturnOpenInboxAsync(
        Guid workflowInstanceId,
        Guid heldByUserId,
        Guid returnToUserId,
        CancellationToken cancellationToken = default)
    {
        if (returnToUserId == Guid.Empty || heldByUserId == returnToUserId)
            return false;

        var held = await FindOpenTransactionHeldByAsync(workflowInstanceId, heldByUserId, cancellationToken);
        if (held == null)
            return false;

        var result = await AssignOpenInboxToUserAsync(
            workflowInstanceId, returnToUserId, returnToUserId, action: 1, cancellationToken);
        return result.InboxAssigned;
    }

    /// <summary>The open task of the request when <paramref name="userId"/> is its assignee; otherwise null.</summary>
    private async Task<(Guid WorkflowId, int TransactionId)?> FindOpenTransactionHeldByAsync(
        Guid workflowInstanceId,
        Guid userId,
        CancellationToken cancellationToken)
    {
        if (userId == Guid.Empty)
            return null;

        var instance = await _repository.GetInstanceByIdAsync(workflowInstanceId, cancellationToken);
        if (instance == null
            || instance.Status is WorkflowInstanceStatus.Completed or WorkflowInstanceStatus.Cancelled)
        {
            return null;
        }

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        var workflowId = instance.WorkflowId;
        await _tableCreator.EnsureLegacyTransactionTableAsync(workflowId, connectionString, cancellationToken);
        var transactionTable = $"workflow.transaction_{workflowId.ToString("N")[..8]}";

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var sql = $@"
SELECT id
FROM {transactionTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
  AND action_status = @ActionStatusOpen
  AND UPPER(TRIM(COALESCE(stage_type, ''))) <> @EndStageType
  AND activity_user_id = @UserId
ORDER BY id DESC
LIMIT 1;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@ActionStatusOpen", ActionStatusOpen);
        cmd.Parameters.AddWithValue("@EndStageType", EndStageType);
        cmd.Parameters.AddWithValue("@UserId", userId);

        var id = await cmd.ExecuteScalarAsync(cancellationToken);
        return id is int transactionId ? (workflowId, transactionId) : null;
    }

    public async Task<WorkflowShareTicketInfo?> GetTicketInfoAsync(
        Guid workflowInstanceId,
        CancellationToken cancellationToken = default)
    {
        var instance = await _repository.GetInstanceByIdAsync(workflowInstanceId, cancellationToken);
        if (instance == null)
            return null;

        var requestNo = string.IsNullOrWhiteSpace(instance.ReferenceNumber) ? null : instance.ReferenceNumber.Trim();
        return new WorkflowShareTicketInfo(instance.WorkflowName, requestNo);
    }

    private static async Task<(int TransactionId, string? ActivityId)?> FindOpenTransactionAsync(
        NpgsqlConnection connection,
        string transactionTable,
        Guid workflowInstanceId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
SELECT id, activity_id
FROM {transactionTable}
WHERE workflow_instance_id = @WorkflowInstanceId
  AND is_deleted = false
  AND action_status = @ActionStatusOpen
  AND UPPER(TRIM(COALESCE(stage_type, ''))) <> @EndStageType
ORDER BY id DESC
LIMIT 1;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@WorkflowInstanceId", workflowInstanceId);
        cmd.Parameters.AddWithValue("@ActionStatusOpen", ActionStatusOpen);
        cmd.Parameters.AddWithValue("@EndStageType", EndStageType);

        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        return (reader.GetInt32(0), reader.IsDBNull(1) ? null : reader.GetString(1));
    }

    private static async Task UpdateTransactionAssigneeAsync(
        NpgsqlConnection connection,
        string transactionTable,
        int transactionId,
        Guid guestUserId,
        Guid modifiedByUserId,
        CancellationToken cancellationToken)
    {
        var sql = $@"
UPDATE {transactionTable}
SET activity_user_id = @ActivityUserId,
    modified_at = now(),
    modified_by = @ModifiedBy
WHERE id = @Id AND is_deleted = false;";

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@ActivityUserId", guestUserId);
        cmd.Parameters.AddWithValue("@ModifiedBy", modifiedByUserId);
        cmd.Parameters.AddWithValue("@Id", transactionId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }
}
