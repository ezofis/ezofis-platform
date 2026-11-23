using SaaSApp.Workflow.Application.Connectors;

namespace SaaSApp.Workflow.Application.Contracts;

public interface IConnectorService
{
    Task<ConnectorDto> CreateAsync(ConnectorUpsertRequest request, CancellationToken cancellationToken = default);

    Task<ConnectorDto?> UpdateAsync(Guid id, ConnectorUpsertRequest request, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<ConnectorDto>> ListAsync(ConnectorListRequest request, CancellationToken cancellationToken = default);

    Task<ConnectorDto?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>
    /// Like <see cref="GetByIdAsync"/> but ConfigJson comes back decrypted and unmasked. For server-side readers
    /// that need a secret; its result must never be returned to a browser. The default (for fakes) is the masked read.
    /// </summary>
    Task<ConnectorDto?> GetByIdForServerAsync(Guid id, CancellationToken cancellationToken = default) =>
        GetByIdAsync(id, cancellationToken);
}
