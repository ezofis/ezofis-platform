using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// A request sent back to a step it already went through (Needs Review -> "Send to Quote") must land on that step again,
/// so the step's job runs instead of seeing the ticket "elsewhere" and doing nothing.
/// </summary>
public sealed class WorkflowRevisitStepTests
{
    private static (List<WorkflowStep> Steps, WorkflowInstance Instance) Build(params (string Name, string StageType)[] defs)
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

    /// <summary>What MoveToNextStep does: finish the step the ticket is on, then start the next one.</summary>
    private static bool Move(WorkflowInstance instance, WorkflowStep from, WorkflowStep to)
    {
        WorkflowStepTransitionHelper.CompleteStepInstance(instance, from.Id, Guid.NewGuid());
        return WorkflowStepTransitionHelper.StartStepInstance(instance, to.Id);
    }

    private static WorkflowStepInstance Current(WorkflowInstance instance) =>
        instance.StepInstances.Single(s => s.Id == instance.CurrentStepInstanceId);

    [Fact]
    public void First_visit_starts_the_step_and_is_not_a_revisit()
    {
        var (steps, instance) = Build(("Quote", "AGENT"), ("Needs Review", "INTERNAL_ACTOR"));

        Assert.False(WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id));

        Assert.Equal("a1", Current(instance).ActivityId);
        Assert.Equal(StepInstanceStatus.InProgress, Current(instance).Status);
    }

    [Fact]
    public void Sent_back_to_a_finished_agent_step_the_ticket_is_on_that_step_again()
    {
        var (steps, instance) = Build(("Quote", "AGENT"), ("Needs Review", "INTERNAL_ACTOR"), ("Done", "END"));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id);
        Move(instance, steps[0], steps[1]); // "No quote" -> Needs Review

        var revisit = Move(instance, steps[1], steps[0]); // reviewer sends it to Quote again

        Assert.True(revisit);
        Assert.Equal("a1", Current(instance).ActivityId);
        Assert.Equal(StepInstanceStatus.InProgress, Current(instance).Status);
        Assert.Null(Current(instance).CompletedAtUtc);
        // and it can go round again
        Assert.True(Move(instance, steps[0], steps[1]));
        Assert.Equal("a2", Current(instance).ActivityId);
    }

    [Fact]
    public void A_condition_step_reached_a_second_time_is_current_again()
    {
        var (steps, instance) = Build(("Check", "CONDITION"), ("Fix", "INTERNAL_ACTOR"));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id);
        Move(instance, steps[0], steps[1]);

        Assert.True(Move(instance, steps[1], steps[0]));
        Assert.Equal("a1", Current(instance).ActivityId);
    }

    [Fact]
    public void A_step_that_sends_the_ticket_to_itself_runs_again()
    {
        var (steps, instance) = Build(("Quote", "AGENT"), ("Done", "END"));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id);

        Assert.True(Move(instance, steps[0], steps[0]));
        Assert.Equal(StepInstanceStatus.InProgress, Current(instance).Status);
    }

    [Fact]
    public void A_failed_step_that_is_reopened_loses_its_old_error()
    {
        var (steps, instance) = Build(("Quote", "AGENT"), ("Needs Review", "INTERNAL_ACTOR"));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id);
        instance.StepInstances.Single(s => s.WorkflowStepId == steps[0].Id).Fail("boom");
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[1].Id);

        Assert.True(Move(instance, steps[1], steps[0]));
        Assert.Null(Current(instance).ErrorMessage);
        Assert.Equal(StepInstanceStatus.InProgress, Current(instance).Status);
    }

    [Fact]
    public void A_step_already_in_progress_is_left_as_it_is()
    {
        var (steps, instance) = Build(("Quote", "AGENT"), ("Needs Review", "INTERNAL_ACTOR"));
        WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id);
        var startedAt = Current(instance).StartedAtUtc;

        Assert.False(WorkflowStepTransitionHelper.StartStepInstance(instance, steps[0].Id));
        Assert.Equal(startedAt, Current(instance).StartedAtUtc);
    }

    [Fact]
    public void Jobs_queued_before_this_change_have_no_run_marker()
    {
        // Hangfire stores the args as JSON; a job queued by the old code has no RunMarker and must still load.
        var json = """{"TenantId":"00000000-0000-0000-0000-000000000001","UserId":"00000000-0000-0000-0000-000000000002","WorkflowId":"00000000-0000-0000-0000-000000000003","InstanceId":"00000000-0000-0000-0000-000000000004","ActivityId":"a1","FormId":"f","RepositoryId":null,"Attempt":1}""";
        var args = Newtonsoft.Json.JsonConvert.DeserializeObject<AgentJobArgs>(json)!;
        Assert.Equal("a1", args.ActivityId);
        Assert.Null(args.RunMarker);
    }
}
