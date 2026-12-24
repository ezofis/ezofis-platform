using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// AP setup names its Agent Builder step "AP Agent". That name must not send the ticket down the old AP agent route, which
/// skips the agent run and never passes the step's PO table to matching.
/// </summary>
public sealed class ApAgentStepNameTests
{
    private static WorkflowStep Step(string name, string? stageType, int order = 1) =>
        WorkflowStep.Create(Guid.NewGuid(), name, StepType.Automated, order, stageType: stageType);

    [Theory]
    [InlineData("AP Agent", "AGENT")]
    [InlineData("ap agent", "agent")]
    public void An_agent_builder_step_named_ap_agent_is_not_the_old_ap_agent(string name, string stageType)
    {
        var step = Step(name, stageType);

        Assert.False(WorkflowStepTransitionHelper.IsApAgentStep(step));
        Assert.Null(WorkflowStepTransitionHelper.TryResolveDedicatedApAgentStep(new[] { step }));
    }

    [Theory]
    [InlineData("Invoice check", "AP_AGENT")]
    [InlineData("AP Agent", null)]
    [InlineData("AP Agent", "INTERNAL_ACTOR")]
    public void Old_ap_agent_steps_are_still_recognised(string name, string? stageType) =>
        Assert.True(WorkflowStepTransitionHelper.IsApAgentStep(Step(name, stageType)));

    [Fact]
    public void Ap_setup_workflow_queues_the_agent_after_start()
    {
        var steps = new List<WorkflowStep> { Step("Manual User", "START"), Step("AP Agent", "AGENT", 2) };
        var instance = WorkflowInstance.Create(Guid.NewGuid(), Guid.NewGuid(), "AP", 1, Guid.NewGuid());

        Assert.Null(WorkflowStepTransitionHelper.TryResolveDedicatedApAgentStep(steps));
        foreach (var s in steps)
            instance.AddStepInstance(WorkflowStepInstance.Create(instance.Id, s.Id, s.Name, s.StepType, s.Order, stageType: s.StageType));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[1].Id);
        Assert.Same(steps[1], AgentStepDetector.StepToQueueOnStart(steps, instance));
    }
}
