namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Contract 4.5 (contracts/agent-builder/summary-table.sql): one latest row per (ticket, agent node).</summary>
public sealed record AgentTicketSummaryRow(
    Guid InstanceId,
    string ActivityId,
    Guid WorkflowId,
    string? NodeName,
    string AgentSlug,
    int AgentVersion,
    Guid RunId,
    string Status,
    string? Outcome,
    /// <summary>One line, at most 120 characters (the writer clips).</summary>
    string? Insight,
    decimal? HeadlineAmount,
    string? Currency,
    string? ReferenceNo,
    string? Project,
    string? Party,
    /// <summary>0..1.</summary>
    decimal? Score,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);
