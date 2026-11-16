using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage.Cloud;

/// <summary>Fallback when a host registers repositories without the Workflow module (which owns connectors).</summary>
internal sealed class UnavailableStorageConnectorAccess : IStorageConnectorAccess
{
    public Task<StorageConnectorInfo> GetAsync(Guid connectorId, bool withAccessToken, CancellationToken cancellationToken = default) =>
        throw new InvalidOperationException("Cloud storage connectors are not available in this service.");

    public Task<string> RefreshAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default) =>
        throw new InvalidOperationException("Cloud storage connectors are not available in this service.");
}
