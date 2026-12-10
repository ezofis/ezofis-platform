using System.Text.Json;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>An SLA table (Settings › Tables) read as a workflow's SLA rules.</summary>
public class WorkflowSlaTableTests
{
    private static readonly List<DataTableColumnDto> Columns =
    [
        new("policy_name", "Policy Name", "TEXT", true),
        new("description", "Description", "LONG_TEXT", false),
        new("sla_steps", "SLA Steps", "TABLE", true, null,
        [
            new("after", "After", "NUMBER", false),
            new("unit", "Time unit", "TEXT", false),
            new("notifyUsers", "Notify users", "TEXT", false),
            new("notifyGroup", "Notify group", "TEXT", false),
            new("notifyInitiator", "Notify initiator", "TEXT", false),
            new("sendBy", "Send by", "TEXT", false),
            new("escalateTo", "Escalate to", "TEXT", false),
            new("escalateUser", "Escalate user", "TEXT", false),
            new("escalateGroup", "Escalate group", "TEXT", false),
            new("escalateStage", "Escalate stage", "TEXT", false),
        ]),
    ];

    private static readonly string ColumnsJson =
        JsonSerializer.Serialize(Columns, new JsonSerializerOptions(JsonSerializerDefaults.Web));

    private static WorkflowSlaMasterValues Read(string rowJson)
    {
        var id = Guid.NewGuid();
        return WorkflowSlaMasterEntry.Read(
            id.ToString(), WorkflowSlaTimerService.TableRow(id, rowJson),
            WorkflowSlaTimerService.TableFields(ColumnsJson), "policy_name");
    }

    [Fact]
    public void ARowIsReadLikeAFormEntry()
    {
        var values = Read("""
            {"policy_name":"Support","description":null,"sla_steps":[
              {"after":"2","unit":"Hours","notifyUsers":"a@example.com, b@example.com","notifyGroup":"Finance","notifyInitiator":"Yes","sendBy":"Email,SMS"},
              {"after":"1","unit":"Days","notifyUsers":"","escalateTo":"User","escalateUser":"boss@example.com"},
              {"after":"3","unit":"Days","escalateTo":"Group","escalateGroup":"Managers"},
              {"after":"4","unit":"Days","escalateTo":"Stage","escalateStage":"Review"}]}
            """);

        Assert.Equal("Support", values.EntryName);
        Assert.Empty(values.Errors);
        Assert.Equal(4, values.Steps!.Count);
        var first = values.Steps[0];
        Assert.Equal((2m, "hours"), (first.After, first.Unit));
        Assert.Equal(["a@example.com", "b@example.com"], first.NotifyUsers);
        Assert.Equal("Finance", first.NotifyGroup);
        Assert.True(first.NotifyInitiator);
        Assert.True(first.SendEmail);
        Assert.True(first.SendSms);
        Assert.Null(first.EscalateTo);
        Assert.Equal(["boss@example.com"], values.Steps[1].EscalateUsers);
        Assert.Equal("Managers", values.Steps[2].EscalateGroup);
        Assert.Equal("Review", values.Steps[3].EscalateStage);
    }

    [Fact]
    public void ARowWithoutStepsIsReportedAndHasNoTimers()
    {
        var values = Read("""{"policy_name":"Empty","sla_steps":null}""");
        Assert.Empty(values.Steps!);
        Assert.Contains("no SLA Steps", Assert.Single(values.Errors));
    }

    [Fact]
    public void OnlyTheTablePrefixNamesATable()
    {
        var id = Guid.NewGuid();
        Assert.True(SlaDataTable.TryParse($"table:{id}", out var parsed));
        Assert.Equal(id, parsed);
        Assert.False(SlaDataTable.TryParse(id.ToString(), out _));
        Assert.False(SlaDataTable.TryParse("12", out _));
        Assert.False(SlaDataTable.TryParse("table:abc", out _));
        Assert.False(SlaDataTable.TryParse(null, out _));
    }

    [Fact]
    public void AnSlaTableNeedsTheColumnsTheSlaReads()
    {
        Assert.Empty(SlaDataTable.MissingColumns(Columns));
        Assert.Equal(["Policy Name", "SLA Steps"], SlaDataTable.MissingColumns([new("x", "Name", "TEXT", false)]));
        Assert.Equal(["Time unit"], SlaDataTable.MissingColumns(
        [
            Columns[0],
            Columns[2] with { Columns = [Columns[2].Columns![0]] },
        ]));
    }

    [Fact]
    public void AnSlaTableIsFilledByHand()
    {
        Assert.False(DataTableSourceTypes.IsSynced(DataTableSourceTypes.Sla));
        Assert.True(DataTableSourceTypes.IsByHand(DataTableSourceTypes.Sla));
        Assert.True(DataTableSourceTypes.IsSynced(DataTableSourceTypes.QuickBooks));
    }
}
