using SaaSApp.Workflow.Application.Workflows;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Which agent steps read their masters from a table of Settings > Tables (so a table in use is not deleted).</summary>
public class WorkflowAgentTablesTests
{
    private static readonly Guid Table = Guid.Parse("85dc9cd7-63ef-4d19-a23e-b13159c87534");

    private static string Step(string id, string name, string source) =>
        "{\"id\":\"" + id + "\",\"type\":\"AGENT\",\"name\":\"" + name
        + "\",\"settings\":{\"agentNode\":{\"agentSlug\":\"ap-invoice\",\"recordSources\":{\"po_master\":\"" + source + "\"}}}}";

    [Fact]
    public void Finds_the_steps_that_read_the_table_by_name_or_id()
    {
        var json = "{\"blocks\":["
            + Step("a1", "AP Invoice", $"table:{Table.ToString().ToUpperInvariant()}") + ","
            + Step("a2", "", $"table:{Table}") + ","
            + Step("a3", "Other table", $"table:{Guid.NewGuid()}") + ","
            + Step("a4", "Master form with the same id", Table.ToString()) + ","
            + """{"id":"a5","type":"AGENT","name":"No masters","settings":{"agentNode":{"agentSlug":"x"}}}""" + "]}";

        Assert.Equal(["AP Invoice", "a2"], WorkflowAgentTables.StepsReading(json, Table));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("not json")]
    [InlineData("{}")]
    public void A_workflow_without_readable_steps_uses_no_table(string? json) =>
        Assert.Empty(WorkflowAgentTables.StepsReading(json, Table));
}
