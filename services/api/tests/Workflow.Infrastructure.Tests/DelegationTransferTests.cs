using System.Reflection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Delegation "transfer current requests".</summary>
public sealed class DelegationTransferTests
{
    private static readonly Guid Workflow = Guid.NewGuid();
    private static readonly Guid Assignee = Guid.NewGuid();
    private static readonly Guid Delegate = Guid.NewGuid();
    private static readonly Guid StageDelegate = Guid.NewGuid();

    [Fact]
    public void A_stage_row_wins_over_a_whole_workflow_row()
    {
        WorkflowDelegationRowDto[] rows =
        [
            new(Workflow, null, Delegate, null),
            new(Workflow, "b2", StageDelegate, null),
        ];

        Assert.Equal(StageDelegate, WorkflowDelegationTransferService.PickDelegate(rows, Workflow, "B2"));
        Assert.Equal(Delegate, WorkflowDelegationTransferService.PickDelegate(rows, Workflow, "b3"));
        Assert.Null(WorkflowDelegationTransferService.PickDelegate(rows, Guid.NewGuid(), "b2"));
    }

    [Fact]
    public async Task Nothing_moves_unless_the_delegation_is_active_with_transfer_on()
    {
        foreach (var (status, transfer) in new[]
                 {
                     (WorkflowDelegationStatus.Scheduled, true),
                     (WorkflowDelegationStatus.Ended, true),
                     (WorkflowDelegationStatus.Active, false),
                 })
        {
            var delegation = new WorkflowDelegationDto(
                Guid.NewGuid(), Guid.NewGuid(), Assignee, [new(Workflow, null, Delegate, null)],
                "2026-01-01", "2026-01-02", false, false, status, WorkflowDelegationPeriodEnd.ReturnToAssignee,
                new WorkflowDelegationActionsDto(false, true, transfer), DateTime.UtcNow, DateTime.UtcNow);
            var delegations = Fake<IWorkflowDelegationService>.Returning(
                nameof(IWorkflowDelegationService.GetAsync), Task.FromResult<WorkflowDelegationDto?>(delegation));

            // Every other dependency throws if it is touched.
            var service = new WorkflowDelegationTransferService(
                Fake<ITenantContext>.Strict(), delegations, Fake<IWorkflowRepository>.Strict(),
                Fake<IUnitOfWork>.Strict(), Fake<IWorkflowLegacyTransactionSyncService>.Strict(),
                Fake<IWorkflowSecurityService>.Strict(), NullLogger<WorkflowDelegationTransferService>.Instance);

            Assert.Equal(0, await service.TransferAsync(delegation.TenantId, delegation.Id));
        }
    }

    [Fact]
    public async Task Nothing_returns_unless_the_delegation_is_over_and_set_to_return()
    {
        foreach (var (status, onPeriodEnd) in new[]
                 {
                     (WorkflowDelegationStatus.Active, WorkflowDelegationPeriodEnd.ReturnToAssignee),
                     (WorkflowDelegationStatus.Completed, WorkflowDelegationPeriodEnd.KeepWithDelegate),
                 })
        {
            var delegation = new WorkflowDelegationDto(
                Guid.NewGuid(), Guid.NewGuid(), Assignee, [new(Workflow, null, Delegate, null)],
                "2026-01-01", "2026-01-02", false, false, status, onPeriodEnd,
                new WorkflowDelegationActionsDto(false, true, true), DateTime.UtcNow, DateTime.UtcNow);
            var service = new WorkflowDelegationTransferService(
                Fake<ITenantContext>.Strict(),
                Fake<IWorkflowDelegationService>.Returning(
                    nameof(IWorkflowDelegationService.GetAsync), Task.FromResult<WorkflowDelegationDto?>(delegation)),
                Fake<IWorkflowRepository>.Strict(), Fake<IUnitOfWork>.Strict(),
                Fake<IWorkflowLegacyTransactionSyncService>.Strict(), Fake<IWorkflowSecurityService>.Strict(),
                NullLogger<WorkflowDelegationTransferService>.Instance);

            Assert.Equal(0, await service.ReturnAsync(delegation.TenantId, delegation.Id));
        }
    }

    [PostgresFact]
    public async Task Lists_only_open_steps_of_unfinished_requests_with_the_assignee()
    {
        var cs = Environment.GetEnvironmentVariable(PostgresFactAttribute.Variable)!;
        var table = $"workflow.transaction_{Workflow.ToString("N")[..8]}";
        var open = Guid.NewGuid();
        var finished = Guid.NewGuid();

        await using var connection = new NpgsqlConnection(cs);
        await connection.OpenAsync();
        async Task Run(string sql)
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            await cmd.ExecuteNonQueryAsync();
        }

        await Run($"""
            CREATE SCHEMA IF NOT EXISTS workflow;
            DROP TABLE IF EXISTS {table};
            CREATE TABLE {table} (
                id integer GENERATED ALWAYS AS IDENTITY, workflow_instance_id uuid, activity_id text,
                stage_type text, review text, action_status int, activity_user_id uuid, is_deleted boolean DEFAULT false);
            """);
        async Task Add(Guid instance, string activity, string stage, string? review, int status, Guid user) =>
            await Run($"""
                INSERT INTO {table} (workflow_instance_id, activity_id, stage_type, review, action_status, activity_user_id)
                VALUES ('{instance}', '{activity}', '{stage}', {(review == null ? "NULL" : $"'{review}'")}, {status}, '{user}');
                """);

        try
        {
            await Add(open, "b1", "START", "Submit", 1, Assignee);
            await Add(open, "b2", "INTERNAL_ACTOR", null, 0, Assignee);
            await Add(Guid.NewGuid(), "b2", "INTERNAL_ACTOR", null, 0, Delegate);
            await Add(finished, "b2", "INTERNAL_ACTOR", null, 0, Assignee);
            await Add(finished, "b3", "END", null, 0, Assignee);

            var rows = await WorkflowDelegationTransferService.ListOpenAsync(cs, Workflow, Assignee, default);

            var row = Assert.Single(rows);
            Assert.Equal((open, "b2"), (row.InstanceId, row.ActivityId));

            // The return at period end only takes back what was recorded as delegated.
            var workflowId = Guid.NewGuid();
            await WorkflowDelegationMailService.RecordAsync(
                connection, workflowId, open, row.TransactionId, "Approve", Assignee, Delegate, default);
            var since = DateTime.UtcNow.AddMinutes(-5);
            Assert.Equal(row.TransactionId, Assert.Single(await WorkflowDelegationMailService.DelegatedTransactionIdsAsync(
                connection, workflowId, Assignee, Delegate, since, default)));
            Assert.Empty(await WorkflowDelegationMailService.DelegatedTransactionIdsAsync(
                connection, workflowId, Delegate, Assignee, since, default));
            Assert.Empty(await WorkflowDelegationTransferService.ListOpenAsync(cs, Guid.NewGuid(), Assignee, default));
        }
        finally
        {
            await Run($"DROP TABLE IF EXISTS {table};");
        }
    }

    public class Fake<T> : DispatchProxy where T : class
    {
        private string? _method;
        private object? _result;

        public static T Strict() => Create<T, Fake<T>>();

        public static T Returning(string method, object result)
        {
            var proxy = Create<T, Fake<T>>();
            var fake = (Fake<T>)(object)proxy;
            fake._method = method;
            fake._result = result;
            return proxy;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod!.Name == _method
                ? _result
                : throw new InvalidOperationException($"Unexpected call: {typeof(T).Name}.{targetMethod.Name}");
    }
}
