using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Services;

/// <summary>Issues a service token for one tenant, for the AI service to call back into the API.</summary>
public interface IServiceAuthTokenProvider
{
    /// <summary>Returns null when service auth is disabled or the tenant is unknown or inactive.</summary>
    Task<ApAgentPilotAuth?> IssueForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default);
}
