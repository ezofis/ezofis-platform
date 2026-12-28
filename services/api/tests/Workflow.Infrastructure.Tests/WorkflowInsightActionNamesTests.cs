using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class WorkflowInsightActionNamesTests
{
    [Fact]
    public void Only_button_names_reach_the_agent_never_block_ids()
    {
        var names = WorkflowInsightService.ActionNames(
            """[{"Id":"e1","ProceedAction":"SATISFIED","ToBlockId":"b4"},{"Id":"e2","ProceedAction":"NOT SATISFIED","ToBlockId":"b7"}]""");

        Assert.Equal(["SATISFIED", "NOT SATISFIED"], names);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void A_step_without_actions_sends_none(string? json) =>
        Assert.Empty(WorkflowInsightService.ActionNames(json));
}
