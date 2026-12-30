using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// "Transfer current requests": each open request whose current step is with the assignee is forwarded to the
/// delegate, the same way the Forward button does it (history entry, inbox to the delegate, Sent for the assignee).
/// </summary>
public sealed class WorkflowDelegationTransferService : IWorkflowDelegationTransferService
{
    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowDelegationService _delegations;
    private readonly IWorkflowRepository _repository;
    private readonly IUnitOfWork _unitOfWork;
    private readonly IWorkflowLegacyTransactionSyncService _transactions;
    private readonly IWorkflowSecurityService _security;
    private readonly ILogger<WorkflowDelegationTransferService> _logger;

    public WorkflowDelegationTransferService(
        ITenantContext tenantContext,
        IWorkflowDelegationService delegations,
        IWorkflowRepository repository,
        IUnitOfWork unitOfWork,
        IWorkflowLegacyTransactionSyncService transactions,
        IWorkflowSecurityService security,
        ILogger<WorkflowDelegationTransferService> logger)
    {
        _tenantContext = tenantContext;
        _delegations = delegations;
        _repository = repository;
        _unitOfWork = unitOfWork;
        _transactions = transactions;
        _security = security;
        _logger = logger;
    }

    public async Task<int> TransferAsync(Guid tenantId, Guid delegationId, CancellationToken cancellationToken = default)
    {
        var delegation = await _delegations.GetAsync(tenantId, delegationId, cancellationToken);
        if (delegation is not { Status: WorkflowDelegationStatus.Active }
            || !delegation.Actions.TransferCurrentRequests)
            return 0;

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var assignee = delegation.AssigneeUserId;
        var moved = 0;
        var failed = 0;

        foreach (var workflowId in delegation.Delegations.Select(r => r.WorkflowId).Distinct())
        {
            var workflow = await _repository.GetByIdWithStepsAsync(workflowId, cancellationToken);
            if (workflow == null || workflow.IsDeleted || workflow.TenantId != tenantId)
                continue;

            var steps = workflow.Steps.OrderBy(s => s.Order).ToList();
            foreach (var (instanceId, activityId, _) in await ListOpenAsync(connectionString, workflowId, assignee, cancellationToken))
            {
                var step = FindStep(steps, activityId);
                if (step == null)
                    continue;
                if (PickDelegate(delegation.Delegations, workflowId, activityId) is not { } delegateId
                    || delegateId == assignee)
                    continue;

                try
                {
                    if (await ForwardAsync(workflowId, instanceId, step, steps, activityId, assignee, delegateId, cancellationToken))
                    {
                        moved++;
                        await RecordTransferAsync(
                            connectionString, workflowId, instanceId, activityId, step.Name, assignee, delegateId, cancellationToken);
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    failed++;
                    _logger.LogError(ex, "Delegation {DelegationId}: request {InstanceId} could not be transferred.", delegationId, instanceId);
                }
            }
        }

        _logger.LogInformation(
            "Delegation {DelegationId}: transferred {Moved} open request(s), {Failed} failed.", delegationId, moved, failed);
        // Let Hangfire try the failed ones again; moved requests are no longer with the assignee.
        if (failed > 0)
            throw new InvalidOperationException($"{failed} request(s) of delegation {delegationId:D} could not be transferred.");
        return moved;
    }

    public async Task<int> ReturnAsync(Guid tenantId, Guid delegationId, CancellationToken cancellationToken = default)
    {
        var delegation = await _delegations.GetAsync(tenantId, delegationId, cancellationToken);
        if (delegation is not { OnPeriodEnd: WorkflowDelegationPeriodEnd.ReturnToAssignee }
            || delegation.Status is not (WorkflowDelegationStatus.Completed or WorkflowDelegationStatus.Ended))
            return 0;

        var connectionString = _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var assignee = delegation.AssigneeUserId;
        var returned = 0;
        var failed = 0;

        foreach (var pair in delegation.Delegations.Select(r => (r.WorkflowId, r.DelegateUserId)).Distinct())
        {
            var (workflowId, delegateId) = pair;
            var workflow = await _repository.GetByIdWithStepsAsync(workflowId, cancellationToken);
            if (workflow == null || workflow.IsDeleted || workflow.TenantId != tenantId)
                continue;

            HashSet<int> delegated;
            await using (var connection = new NpgsqlConnection(connectionString))
            {
                await connection.OpenAsync(cancellationToken);
                delegated = await WorkflowDelegationMailService.DelegatedTransactionIdsAsync(
                    connection, workflowId, assignee, delegateId, delegation.CreatedAtUtc, cancellationToken);
            }

            if (delegated.Count == 0)
                continue;

            var steps = workflow.Steps.OrderBy(s => s.Order).ToList();
            foreach (var (instanceId, activityId, transactionId) in await ListOpenAsync(connectionString, workflowId, delegateId, cancellationToken))
            {
                var step = FindStep(steps, activityId);
                if (step == null || !delegated.Contains(transactionId))
                    continue;

                try
                {
                    if (await ForwardAsync(workflowId, instanceId, step, steps, activityId, delegateId, assignee, cancellationToken))
                        returned++;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    failed++;
                    _logger.LogError(ex, "Delegation {DelegationId}: request {InstanceId} could not be returned.", delegationId, instanceId);
                }
            }
        }

        _logger.LogInformation(
            "Delegation {DelegationId}: returned {Returned} open request(s), {Failed} failed.", delegationId, returned, failed);
        if (failed > 0)
            throw new InvalidOperationException($"{failed} request(s) of delegation {delegationId:D} could not be returned.");
        return returned;
    }

    private static async Task RecordTransferAsync(
        string connectionString,
        Guid workflowId,
        Guid instanceId,
        string activityId,
        string? stageName,
        Guid assignee,
        Guid delegateId,
        CancellationToken cancellationToken)
    {
        var open = await ListOpenAsync(connectionString, workflowId, delegateId, cancellationToken);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        foreach (var row in open.Where(r => r.InstanceId == instanceId && r.ActivityId == activityId))
            await WorkflowDelegationMailService.RecordAsync(
                connection, workflowId, instanceId, row.TransactionId, stageName, assignee, delegateId, cancellationToken);
    }

    private static WorkflowStep? FindStep(IReadOnlyList<WorkflowStep> steps, string activityId) =>
        steps.FirstOrDefault(s =>
            string.Equals(s.ActivityId, activityId, StringComparison.OrdinalIgnoreCase)
            || (Guid.TryParse(activityId, out var stepId) && stepId == s.Id));

    private async Task<bool> ForwardAsync(
        Guid workflowId,
        Guid instanceId,
        WorkflowStep step,
        IReadOnlyList<WorkflowStep> steps,
        string activityId,
        Guid assignee,
        Guid delegateId,
        CancellationToken cancellationToken)
    {
        var instance = await _repository.GetInstanceByIdAsync(instanceId, cancellationToken);
        if (instance == null || instance.WorkflowId != workflowId
            || instance.Status is WorkflowInstanceStatus.Cancelled or WorkflowInstanceStatus.Completed)
            return false;

        var result = await _transactions.SyncTransactionByActivityIdAsync(
            workflowId, instanceId, instance.ReferenceNumber, step, steps, activityId,
            userId: assignee,
            activityUserId: delegateId,
            review: "Forward",
            mailboxForm: null,
            cancellationToken);
        if (result.Status != LegacyTransactionSyncStatus.Forwarded)
            return false;

        await _security.EnsureUserWorkflowAccessAsync(workflowId, delegateId, assignee, cancellationToken);
        instance.Reassign(delegateId);
        await _repository.UpdateInstanceAsync(instance, cancellationToken);
        await _unitOfWork.SaveChangesAsync(cancellationToken);
        return true;
    }

    /// <summary>The delegate for a stage: a row for that stage wins over a row for the whole workflow.</summary>
    internal static Guid? PickDelegate(IReadOnlyList<WorkflowDelegationRowDto> rows, Guid workflowId, string activityId)
    {
        var row = rows.FirstOrDefault(r => r.WorkflowId == workflowId
                      && string.Equals(r.StageId, activityId, StringComparison.OrdinalIgnoreCase))
                  ?? rows.FirstOrDefault(r => r.WorkflowId == workflowId && string.IsNullOrEmpty(r.StageId));
        return row?.DelegateUserId;
    }

    /// <summary>Open steps of unfinished requests that are with this user.</summary>
    internal static async Task<IReadOnlyList<(Guid InstanceId, string ActivityId, int TransactionId)>> ListOpenAsync(
        string connectionString, Guid workflowId, Guid assignee, CancellationToken cancellationToken)
    {
        var table = $"workflow.transaction_{workflowId.ToString("N")[..8]}";
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        await using (var exists = new NpgsqlCommand("SELECT to_regclass(@Table) IS NOT NULL;", connection))
        {
            exists.Parameters.AddWithValue("@Table", table);
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
                return [];
        }

        var sql = $"""
            SELECT t.workflow_instance_id, t.activity_id, t.id
            FROM {table} t
            WHERE t.is_deleted = false
              AND t.action_status = 0
              AND COALESCE(BTRIM(t.review), '') = ''
              AND t.activity_user_id = @Assignee
              AND UPPER(TRIM(COALESCE(t.stage_type, ''))) <> 'END'
              AND NOT EXISTS (
                  SELECT 1 FROM {table} e
                  WHERE e.is_deleted = false
                    AND e.workflow_instance_id = t.workflow_instance_id
                    AND {WorkflowStepTransitionHelper.FinishedEndRowSql("e")})
            ORDER BY t.id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Assignee", assignee);
        var rows = new List<(Guid, string, int)>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            rows.Add((reader.GetGuid(0), reader.IsDBNull(1) ? string.Empty : reader.GetString(1), reader.GetInt32(2)));
        return rows;
    }
}
