using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Which Agent step the start handler queues. The start bootstrap submits the START step and moves the ticket on by itself, so the
/// step to run is the one the ticket is on now (usually the second step), not only the first one.
/// </summary>
public sealed class AgentStartEnqueueTests
{
    private static (List<WorkflowStep> Steps, WorkflowInstance Instance) Build(params (string Name, string? StageType)[] defs)
    {
        var wf = Guid.NewGuid();
        var steps = defs
            .Select((d, i) => WorkflowStep.Create(wf, d.Name, StepType.Manual, i + 1, activityId: $"a{i + 1}", stageType: d.StageType))
            .ToList();
        var instance = WorkflowInstance.Create(Guid.NewGuid(), wf, "RFQ", 1, Guid.NewGuid());
        foreach (var s in steps)
            instance.AddStepInstance(WorkflowStepInstance.Create(instance.Id, s.Id, s.Name, s.StepType, s.Order, activityId: s.ActivityId, stageType: s.StageType));
        return (steps, instance);
    }

    private static void MoveTo(WorkflowInstance instance, WorkflowStep step)
    {
        // The bootstrap completes START and starts the next step instance (WorkflowStepTransitionHelper.StartStepInstance).
        WorkflowStepTransitionHelper.StartStepInstance(instance, step.Id);
    }

    [Fact]
    public void Start_then_agent_queues_the_agent_the_ticket_moved_to()
    {
        var (steps, instance) = Build(("Enquiry", "START"), ("Document Preparation", "AGENT"), ("Review", "INTERNAL_ACTOR"));
        MoveTo(instance, steps[1]);
        Assert.Same(steps[1], AgentStepDetector.StepToQueueOnStart(steps, instance));
    }

    [Fact]
    public void Start_then_human_step_queues_nothing()
    {
        var (steps, instance) = Build(("Enquiry", "START"), ("Review", "INTERNAL_ACTOR"), ("Agent later", "AGENT"));
        MoveTo(instance, steps[1]);
        Assert.Null(AgentStepDetector.StepToQueueOnStart(steps, instance));
    }

    [Fact]
    public void Agent_as_first_step_is_queued_once()
    {
        var (steps, instance) = Build(("Agent first", "AGENT"), ("Review", "INTERNAL_ACTOR"));
        MoveTo(instance, steps[0]);
        Assert.Same(steps[0], AgentStepDetector.StepToQueueOnStart(steps, instance));
    }

    [Fact]
    public void Without_a_current_step_it_falls_back_to_the_first_step_and_never_returns_two_steps()
    {
        var (agentFirst, i1) = Build(("Agent first", "AGENT"), ("Agent second", "AGENT"));
        Assert.Same(agentFirst[0], AgentStepDetector.StepToQueueOnStart(agentFirst, i1));

        var (startFirst, i2) = Build(("Enquiry", "START"), ("Agent", "AGENT"));
        Assert.Null(AgentStepDetector.StepToQueueOnStart(startFirst, i2));
    }

    [Fact]
    public void Empty_workflow_queues_nothing()
    {
        var instance = WorkflowInstance.Create(Guid.NewGuid(), Guid.NewGuid(), "RFQ", 1, Guid.NewGuid());
        Assert.Null(AgentStepDetector.StepToQueueOnStart(new List<WorkflowStep>(), instance));
    }
}
