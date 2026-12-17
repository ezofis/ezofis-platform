using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Tenants with no SLA are skipped for a while, and a workflow save or publish wakes them at once.</summary>
public sealed class WorkflowSlaTenantGateTests
{
    [Fact]
    public void A_tenant_is_checked_until_a_pass_finds_nothing_to_do()
    {
        var tenant = Guid.NewGuid();
        Assert.False(WorkflowSlaTenantGate.IsQuiet(tenant, DateTimeOffset.UtcNow));
    }

    [Fact]
    public void A_quiet_tenant_is_skipped_then_checked_again_after_QuietFor()
    {
        var tenant = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;

        WorkflowSlaTenantGate.MarkQuiet(tenant, now);

        Assert.True(WorkflowSlaTenantGate.IsQuiet(tenant, now.AddMinutes(1)));
        Assert.False(WorkflowSlaTenantGate.IsQuiet(tenant, now + WorkflowSlaTenantGate.QuietFor));
    }

    [Fact]
    public void Saving_or_publishing_a_workflow_wakes_the_tenant()
    {
        var tenant = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        WorkflowSlaTenantGate.MarkQuiet(tenant, now);

        WorkflowSlaTenantGate.Wake(tenant);

        Assert.False(WorkflowSlaTenantGate.IsQuiet(tenant, now.AddSeconds(1)));
    }

    [Fact]
    public void Waking_another_tenant_leaves_this_one_quiet()
    {
        var quiet = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        WorkflowSlaTenantGate.MarkQuiet(quiet, now);

        WorkflowSlaTenantGate.Wake(Guid.NewGuid());
        WorkflowSlaTenantGate.Wake(null);

        Assert.True(WorkflowSlaTenantGate.IsQuiet(quiet, now.AddSeconds(1)));
    }
}
