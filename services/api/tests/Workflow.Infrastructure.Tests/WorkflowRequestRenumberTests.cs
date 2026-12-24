using System.Reflection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Domain.Enums;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace Workflow.Infrastructure.Tests;

public class WorkflowRequestRenumberTests
{
    private static readonly DateTime Allocated = new(2026, 11, 9, 10, 0, 0, DateTimeKind.Utc);

    private static RequestNumberToken T(string key, string value) => new(key, value);

    private static readonly RequestNumberToken[] Format =
    [
        T("seperator", "-"), T("prefix", "INV"), T("year", "yyyy"), T("formColumn", "Invoice No"), T("autoIncrement", "4"),
    ];

    private static Dictionary<string, string> Invoice(string? value) =>
        value is null
            ? new(StringComparer.OrdinalIgnoreCase)
            : new(StringComparer.OrdinalIgnoreCase) { ["Invoice No"] = value };

    [Fact]
    public void Starts_as_REQ_until_the_field_has_a_value()
    {
        Assert.Equal("REQ-0012", WorkflowRequestNumberTemplate.RenderAllocated(Format, 12, Allocated, Invoice(null)));
        Assert.Equal("INV-2026-3005-0012", WorkflowRequestNumberTemplate.RenderAllocated(Format, 12, Allocated, Invoice("3005")));
    }

    [Fact]
    public void A_format_without_a_form_column_is_not_replaced_by_REQ()
    {
        RequestNumberToken[] dated = [T("prefix", "EXP"), T("month", "mm"), T("autoIncrement", "1")];

        Assert.Equal("EXP-11-3", WorkflowRequestNumberTemplate.RenderAllocated(dated, 3, Allocated, Invoice(null)));
    }

    [Theory]
    [InlineData("3005", "REQ-0012", "INV-2026-3005-0012")]
    [InlineData("3006", "INV-2026-3005-0012", "INV-2026-3006-0012")]
    [InlineData("3005", "INV-2026-3005-0012", null)] // unchanged
    [InlineData(null, "INV-2026-3005-0012", null)] // cleared: the number stays
    [InlineData("REQ-0012", "REQ-0012", null)] // the start archive's stand-in is not a value
    public void New_value_keeps_sequence_and_date_parts(string? value, string current, string? expected)
    {
        Assert.Equal(expected, WorkflowRequestRenumberService.DecideNewNumber(
            Format, 12, Allocated, Invoice(value), current, WorkflowInstanceStatus.Running));
    }

    [Theory]
    [InlineData(WorkflowInstanceStatus.Completed)]
    [InlineData(WorkflowInstanceStatus.Cancelled)]
    public void A_finished_request_keeps_its_number(WorkflowInstanceStatus status)
    {
        Assert.Null(WorkflowRequestRenumberService.DecideNewNumber(
            Format, 12, Allocated, Invoice("3005"), "REQ-0012", status));
    }

    [Fact]
    public void A_value_too_long_for_the_column_is_not_used()
    {
        Assert.Null(WorkflowRequestRenumberService.DecideNewNumber(
            Format, 12, Allocated, Invoice(new string('9', 130)), "REQ-0012", WorkflowInstanceStatus.Running));
    }

    /// <summary>
    /// Start with an empty field, fill it, correct it, complete: against a real Postgres given in
    /// SLA_E2E_POSTGRES, like the other end-to-end tests.
    /// </summary>
    [Fact]
    public async Task Saved_form_values_renumber_the_open_request_everywhere()
    {
        var server = Environment.GetEnvironmentVariable("SLA_E2E_POSTGRES");
        if (string.IsNullOrWhiteSpace(server))
            return;

        var name = $"renumber_e2e_{Guid.NewGuid():N}";
        await Exec(server, $"CREATE DATABASE {name};");
        var database = new NpgsqlConnectionStringBuilder(server) { Database = name, Pooling = false }.ConnectionString;
        try
        {
            await RunScenarioAsync(database);
        }
        finally
        {
            await Exec(server, $"DROP DATABASE IF EXISTS {name} WITH (FORCE);");
        }
    }

    private static async Task RunScenarioAsync(string database)
    {
        var workflowId = Guid.NewGuid();
        var instanceId = Guid.NewGuid();
        var entryId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var formId = Guid.NewGuid().ToString("D");
        var suffix = workflowId.ToString("N")[..8];
        var formTable = $"dbo.\"ezfb_{FormIdNaming.GetEzfbTableSuffix(FormIdNaming.NormalizeFormId(formId))}_items\"";
        const string tokens = """[{"id":"1","key":"seperator","value":"-"},{"id":"2","key":"prefix","value":"INV"},{"id":"3","key":"year","value":"yyyy"},{"id":"4","key":"formColumn","value":"Invoice No"},{"id":"5","key":"autoIncrement","value":4}]""";
        var workflowJson = System.Text.Json.JsonSerializer.Serialize(
            new { settings = new { general = new { processNumberPrefix = tokens } } });

        var tenant = Stub<ITenantContext>(method => method.Name == "get_ConnectionString" ? database : null);
        var json = Stub<IWorkflowJsonStorageService>(method =>
            method.Name == nameof(IWorkflowJsonStorageService.GetWorkflowJsonAsync)
                ? Task.FromResult<string?>(workflowJson)
                : null);
        var numbers = new WorkflowTicketNumberService(tenant, json);
        var renumber = new WorkflowRequestRenumberService(tenant, json, NullLogger<WorkflowRequestRenumberService>.Instance);

        await Exec(database, "CREATE SCHEMA IF NOT EXISTS workflow; CREATE SCHEMA IF NOT EXISTS dbo;");
        var creator = new WorkflowTableCreator();
        await creator.EnsureWorkflowTablesForStartAsync(workflowId, database);
        await creator.EnsureLegacyMailboxTablesAsync(workflowId, database);

        var allocation = await numbers.AllocateNextAsync(workflowId, formId: formId);
        Assert.Equal("REQ-0001", allocation.Number);

        await Exec(database, $"""
            CREATE TABLE dbo."wFormControl" (id integer, "wFormId" text, "parentId" integer NOT NULL DEFAULT 0, "jsonId" text,
                name text, type text, "columnName" varchar(200), "isDeleted" boolean NOT NULL DEFAULT false);
            INSERT INTO dbo."wFormControl" (id, "wFormId", "jsonId", name, type, "columnName")
                VALUES (1, '{formId}', 'fld1', 'Invoice No', 'SHORT_TEXT', 'Invoice No');
            CREATE TABLE {formTable} (item_id uuid PRIMARY KEY, "Invoice No" text, created_at text, modified_at text,
                created_by text, modified_by text, is_deleted boolean NOT NULL DEFAULT false);
            INSERT INTO {formTable} (item_id) VALUES ('{entryId}');
            INSERT INTO workflow.workflow_instances_{suffix} (id, tenant_id, workflow_id, workflow_name, workflow_version, status, started_by, reference_number)
                VALUES ('{instanceId}', '{Guid.NewGuid()}', '{workflowId}', 'AP', 1, 1, '{userId}', 'REQ-0001');
            INSERT INTO workflow.process_form_{suffix} (workflow_instance_id, w_form_id, form_entry_id, created_by)
                VALUES ('{instanceId}', '{formId}', '{entryId}', '{userId}');
            INSERT INTO workflow.inbox_{suffix} (workflow_instance_id, reference_number) VALUES ('{instanceId}', 'REQ-0001');
            INSERT INTO workflow.sent_{suffix} (workflow_instance_id, reference_number) VALUES (upper('{instanceId}'), 'REQ-0001');
            """);
        await renumber.TrackAsync(workflowId, instanceId, allocation);

        // Nothing saved yet.
        Assert.Equal("REQ-0001", await renumber.RenumberAsync(workflowId, instanceId));

        // The value arrives through the same write the request screen and the agents use.
        var forms = new WorkflowApAgentMoveNextService(
            tenant, creator, Stub<SaaSApp.Repository.Application.Contracts.IRepositoryItemQueryService>(),
            NullLogger<WorkflowApAgentMoveNextService>.Instance, renumber: renumber);
        await forms.ApplyFormDataToEzfbAsync(formId, entryId, new Dictionary<string, string> { ["fld1"] = "3005" });

        var expected = $"INV-{allocation.AllocatedAtUtc.Year}-3005-0001";
        Assert.Equal(expected, await Number(database, $"workflow_instances_{suffix}"));
        Assert.Equal(expected, await Number(database, $"inbox_{suffix}"));
        Assert.Equal(expected, await Number(database, $"sent_{suffix}"));

        // A correction, written straight to the table as the agent service does.
        await Exec(database, $"""UPDATE {formTable} SET "Invoice No" = '3006';""");
        await renumber.RenumberForEntryAsync(entryId);
        var corrected = $"INV-{allocation.AllocatedAtUtc.Year}-3006-0001";
        Assert.Equal(corrected, await Number(database, $"inbox_{suffix}"));

        Assert.Equal(
            $"REQ-0001,{expected}",
            await Scalar(database, "SELECT string_agg(reference_number, ',' ORDER BY id) FROM workflow.request_number_history;"));

        // Completed: locked.
        await Exec(database, $"""
            UPDATE workflow.workflow_instances_{suffix} SET status = 3;
            UPDATE {formTable} SET "Invoice No" = '3007';
            """);
        await renumber.RenumberForEntryAsync(entryId);
        Assert.Equal(corrected, await Number(database, $"workflow_instances_{suffix}"));
    }

    private static Task<string?> Number(string database, string table) =>
        Scalar(database, $"SELECT reference_number FROM workflow.{table};");

    private static async Task<string?> Scalar(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, connection);
        return await cmd.ExecuteScalarAsync() as string;
    }

    private static async Task Exec(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var cmd = new NpgsqlCommand(sql, connection);
        await cmd.ExecuteNonQueryAsync();
    }

    private static TService Stub<TService>(Func<MethodInfo, object?>? handler = null) where TService : class
    {
        var proxy = DispatchProxy.Create<TService, StubProxy>();
        ((StubProxy)(object)proxy).Handler = handler;
        return proxy;
    }

    private class StubProxy : DispatchProxy
    {
        public Func<MethodInfo, object?>? Handler { get; set; }

        protected override object? Invoke(MethodInfo? method, object?[]? args) => Handler?.Invoke(method!);
    }
}
