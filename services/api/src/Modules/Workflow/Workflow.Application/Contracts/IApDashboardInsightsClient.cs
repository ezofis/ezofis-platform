namespace SaaSApp.Workflow.Application.Contracts;

public interface IApDashboardInsightsClient
{
    /// <summary>
    /// POSTs the dashboard as <c>intent=insight</c> / <c>payload.insight_json</c>
    /// to the agents <c>/chat</c> endpoint and returns insight strings.
    /// Returns an empty list when disabled or on failure (dashboard still returns).
    /// </summary>
    Task<ApDashboardInsightsAnswer> GetInsightsAsync(
        ApDashboardResult dashboard,
        CancellationToken cancellationToken = default);
}

/// <summary>The insight lines, and the agent's raw /chat answer (its <c>token_usage</c> sets the credit charge).</summary>
public sealed record ApDashboardInsightsAnswer(IReadOnlyList<string> Insights, string? AgentBody = null)
{
    public static readonly ApDashboardInsightsAnswer None = new(Array.Empty<string>());
}
