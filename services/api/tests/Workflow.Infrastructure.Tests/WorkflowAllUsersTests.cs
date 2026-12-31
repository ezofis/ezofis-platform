using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class WorkflowAllUsersTests
{
    [Fact]
    public void An_all_users_step_saves_only_the_mark_and_no_user_ids()
    {
        var (assigned, approvers) = WorkflowStepSyncService.ResolveAssignees(
            [Guid.NewGuid().ToString("D")], groups: null, allUsers: true);

        Assert.Null(assigned);
        Assert.Equal($"[\"{WorkflowStep.AllUsersApprover}\"]", approvers);
    }

    [Fact]
    public void Other_steps_are_not_marked()
    {
        var (_, approvers) = WorkflowStepSyncService.ResolveAssignees([Guid.NewGuid().ToString("D")]);

        Assert.DoesNotContain(WorkflowStep.AllUsersApprover, approvers);
    }

    [Fact]
    public void The_visibility_check_stays_inside_the_workflow_organization_and_leaves_out_guests()
    {
        var sql = WorkflowAllUsers.CanSeeSql("w", "@UserId");

        Assert.StartsWith("EXISTS (", sql);
        Assert.Contains("allu.\"TenantId\" = w.\"TenantId\"", sql);
        Assert.Contains("allu.\"Role\" <> 'ExternalUser'", sql);
    }
}
