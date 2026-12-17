using System.Collections.Concurrent;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Tenants the SLA pass may skip for a while: no workflow with SLA, no SLA timer waiting and no SLA message to send.
/// The pass runs every minute for every active tenant and opens a connection each time; most tenants have no SLA at
/// all, so this saves those connections. A quiet tenant is still checked every <see cref="QuietFor"/>, and saving or
/// publishing a workflow wakes its tenant at once (in this API instance; another instance picks it up within
/// <see cref="QuietFor"/>).
/// </summary>
public static class WorkflowSlaTenantGate
{
    public static readonly TimeSpan QuietFor = TimeSpan.FromMinutes(10);

    private static readonly ConcurrentDictionary<Guid, DateTimeOffset> QuietUntil = new();

    /// <summary>True while the tenant's last SLA pass found nothing to do, less than <see cref="QuietFor"/> ago.</summary>
    public static bool IsQuiet(Guid tenantId, DateTimeOffset now) =>
        QuietUntil.TryGetValue(tenantId, out var until) && now < until;

    public static void MarkQuiet(Guid tenantId, DateTimeOffset now) => QuietUntil[tenantId] = now + QuietFor;

    /// <summary>The tenant is checked on the next SLA pass (a workflow was saved or published, or SLA work was found).</summary>
    public static void Wake(Guid? tenantId)
    {
        if (tenantId is { } id)
            QuietUntil.TryRemove(id, out _);
    }
}
