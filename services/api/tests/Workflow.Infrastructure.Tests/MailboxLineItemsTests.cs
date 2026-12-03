using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The inbox copy of the form: line items must never replace another field's value.</summary>
public sealed class MailboxLineItemsTests
{
    private const string SizeRows = """[{"col_size":"36"}]""";
    private const string Lines = """[{"col_product":"EXAMPLE-1","col_qty":"2"}]""";

    private static Dictionary<string, JsonElement> Compose(Dictionary<string, string> fields, string? lines)
    {
        var json = MoveToNextStepFormDataComposer.FromParsedFields(fields, lines);
        using var doc = JsonDocument.Parse(json!);
        return doc.RootElement.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.Clone());
    }

    [Fact]
    public void Lines_already_in_the_fields_leave_an_earlier_table_alone()
    {
        var result = Compose(new() { ["ctl_sizes"] = SizeRows, ["ctl_lines"] = Lines }, Lines);

        Assert.Equal(["ctl_sizes", "ctl_lines"], result.Keys);
        Assert.Equal(SizeRows, result["ctl_sizes"].GetRawText());
        Assert.Equal(Lines, result["ctl_lines"].GetRawText());
    }

    [Fact]
    public void Separate_lines_get_their_own_key()
    {
        var result = Compose(new() { ["ctl_sizes"] = SizeRows, ["ctl_a_b"] = "text" }, Lines);

        Assert.Equal(SizeRows, result["ctl_sizes"].GetRawText());
        Assert.Equal("text", result["ctl_a_b"].GetString());
        Assert.Equal(Lines, result["Line Item"].GetRawText());
    }

    [Fact]
    public void Separate_lines_replace_a_field_named_as_line_items()
    {
        var result = Compose(new() { ["ctl_sizes"] = SizeRows, ["lineItems"] = "[]" }, Lines);

        Assert.Equal(["ctl_sizes", "lineItems"], result.Keys);
        Assert.Equal(Lines, result["lineItems"].GetRawText());
    }

    [Fact]
    public async Task Agent_step_with_line_items_keeps_the_table_already_on_the_ticket()
    {
        // The qualifier fixture with its first output table labelled "Line Item", on a ticket
        // that already holds a table of its own.
        var controls = AgentOutputMapperTests.QualifierForm()
            .Select(c => c.JsonId == "ctl_matched_items"
                ? new AgentFormControl(c.Id, 0, c.JsonId, "Line Item", "DYNAMIC_TABLE", null, "Line Item")
                : c)
            .ToList();
        var store = new AgentOutputMapperTests.FakeStore
        {
            Controls = controls,
            Existing = """{"ctl_sizes":[{"col_size":"36"}]}""",
        };
        using var output = JsonDocument.Parse(File.ReadAllText(
            Path.Combine(AgentOutputMapperTests.Fixtures(), "envelopes", "ftl-qualify.qualify.json")));

        var result = await new AgentOutputMapper(store).BuildAsync(new AgentMapRequest
        {
            WorkflowId = Guid.NewGuid(),
            InstanceId = Guid.NewGuid(),
            ActivityId = "act_qualify",
            Settings = AgentOutputMapperTests.QualifyNode(),
            Output = output.RootElement.GetProperty("output").Clone(),
            RunId = "run-1",
        });

        Assert.NotNull(result.FormLineItemsJson);
        using var mailbox = JsonDocument.Parse(result.MailboxFormDataJson!);
        Assert.Equal(SizeRows, mailbox.RootElement.GetProperty("ctl_sizes").GetRawText());
        Assert.Equal(2, mailbox.RootElement.GetProperty("ctl_matched_items").GetArrayLength());
    }
}
