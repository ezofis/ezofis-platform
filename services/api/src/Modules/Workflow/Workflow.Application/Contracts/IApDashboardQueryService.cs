namespace SaaSApp.Workflow.Application.Contracts;

public interface IApDashboardQueryService
{
  Task<ApDashboardResult> GetDashboardAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken = default);

  /// <summary>AI insight strings for the same filters. Slow, so kept apart from <see cref="GetDashboardAsync"/>.</summary>
  Task<IReadOnlyList<string>> GetInsightsAsync(
    Guid tenantId,
    ApDashboardRequest request,
    CancellationToken cancellationToken = default);
}
