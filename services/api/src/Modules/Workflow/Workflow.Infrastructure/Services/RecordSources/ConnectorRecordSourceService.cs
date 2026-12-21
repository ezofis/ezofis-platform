using SaaSApp.Workflow.Application.Connectors;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services.RecordSources;

/// <summary>
/// Picks the record provider for a connection (by its ProviderCode) and checks a lookup before it reaches the provider:
/// the entity must be one the provider supplies, the key field one it can look up by, the value not empty.
/// </summary>
public sealed class ConnectorRecordSourceService : IConnectorRecordSourceService
{
    public const int DefaultLimit = 5;
    public const int MaxLimit = 20;
    public const int MaxValueLength = 200;

    private readonly IConnectorService _connectors;
    private readonly IReadOnlyDictionary<string, IConnectorRecordProvider> _providers;

    public ConnectorRecordSourceService(IConnectorService connectors, IEnumerable<IConnectorRecordProvider> providers)
    {
        _connectors = connectors;
        _providers = providers.ToDictionary(p => p.ProviderCode, StringComparer.OrdinalIgnoreCase);
    }

    public async Task<ConnectorRecordCapabilities> DescribeAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        var (providerCode, provider) = await ResolveAsync(connectorId, cancellationToken);
        return new ConnectorRecordCapabilities(connectorId, providerCode, provider?.Entities ?? []);
    }

    public async Task<ConnectorRecordLookupResponse> LookupAsync(
        Guid connectorId,
        ConnectorRecordLookupRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request is null)
            throw new InvalidOperationException("A lookup needs entity, keyField and value.");
        var entity = (request.Entity ?? string.Empty).Trim();
        var value = (request.Value ?? string.Empty).Trim();
        if (entity.Length == 0)
            throw new InvalidOperationException("entity is required.");
        if (value.Length == 0)
            throw new InvalidOperationException("value is required.");
        if (value.Length > MaxValueLength)
            throw new InvalidOperationException($"value is longer than {MaxValueLength} characters.");
        var limit = Math.Clamp(request.Limit ?? DefaultLimit, 1, MaxLimit);

        var (providerCode, provider) = await ResolveAsync(connectorId, cancellationToken);
        if (provider is null)
            throw new NotSupportedException($"{providerCode} connections do not supply records yet.");
        var info = provider.Entities.FirstOrDefault(e => string.Equals(e.Entity, entity, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotSupportedException(
                $"{providerCode} connections do not supply '{entity}'. They supply: {string.Join(", ", provider.Entities.Select(e => e.Entity))}.");
        var keyField = info.KeyFields.FirstOrDefault(k => string.Equals(k, (request.KeyField ?? string.Empty).Trim(), StringComparison.OrdinalIgnoreCase))
            ?? throw new InvalidOperationException(
                $"'{info.Entity}' can be looked up only by: {string.Join(", ", info.KeyFields)}.");

        var records = await provider.LookupAsync(connectorId, info.Entity, keyField, value, limit, cancellationToken);
        var kept = records.Take(limit).ToList();
        return new ConnectorRecordLookupResponse(info.Entity, kept.Count > 0, kept.Count, kept);
    }

    private async Task<(string ProviderCode, IConnectorRecordProvider? Provider)> ResolveAsync(Guid connectorId, CancellationToken cancellationToken)
    {
        var connector = await _connectors.GetByIdAsync(connectorId, cancellationToken);
        if (connector is null || connector.IsDeleted)
            throw new ConnectorRecordSourceNotFoundException("Connector not found.");
        var code = connector.ProviderCode ?? string.Empty;
        return (code, _providers.TryGetValue(code, out var provider) ? provider : null);
    }
}
