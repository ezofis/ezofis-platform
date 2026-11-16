namespace SaaSApp.Workflow.Application.Contracts;

// Contract 4.4/4.5. Writer: called by the engine when a run finishes (P2-B calls, P2-E implements). Reader: list/inbox and ticket header (P2-E, P2-G).

public interface IAgentTicketSummaryWriter
{
    /// <summary>Upsert on (InstanceId, ActivityId); a newer attempt replaces the row. Insight is clipped to 120 characters.</summary>
    Task UpsertAsync(AgentTicketSummaryRow row, CancellationToken cancellationToken = default);
}

public interface IAgentTicketSummaryReader
{
    Task<AgentTicketSummaryRow?> GetAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default);

    /// <summary>All agent nodes of one ticket, ordered by UpdatedAt.</summary>
    Task<IReadOnlyList<AgentTicketSummaryRow>> ListForInstanceAsync(Guid instanceId, CancellationToken cancellationToken = default);

    /// <summary>For list pages: the rows of many tickets in one query (no per-row calls).</summary>
    Task<IReadOnlyDictionary<Guid, IReadOnlyList<AgentTicketSummaryRow>>> GetManyAsync(IReadOnlyCollection<Guid> instanceIds, CancellationToken cancellationToken = default);
}
