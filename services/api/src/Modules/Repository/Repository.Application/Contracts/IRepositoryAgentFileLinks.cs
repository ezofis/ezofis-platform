namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// What to give a Python agent as a document's <c>filepath</c>. Agents read EZOFIS files straight from the tenant
/// blob container; a file in a cloud folder (GCP, OneDrive, Google Drive) gets a short-lived signed link to the
/// API instead, which streams it through the repository storage. Agents never hold cloud credentials.
/// </summary>
public interface IRepositoryAgentFileLinks
{
    /// <summary>
    /// <paramref name="storedPath"/> for EZOFIS items (unchanged behaviour); a signed API link for cloud items.
    /// Returns <paramref name="storedPath"/> when the item is unknown or no link base URL is configured.
    /// </summary>
    Task<string?> ForAgentAsync(
        Guid tenantId,
        Guid? repositoryId,
        Guid? itemId,
        string? storedPath,
        CancellationToken cancellationToken = default);

    /// <summary>True when the item's file is outside EZOFIS storage (agents cannot read its path).</summary>
    Task<bool> IsOutsideEzofisAsync(Guid tenantId, Guid repositoryId, Guid itemId, CancellationToken cancellationToken = default);

    /// <summary>Checks a signed link token (signature and expiry).</summary>
    bool TryReadToken(string token, out RepositoryAgentFileToken? file);
}

public sealed record RepositoryAgentFileToken(Guid TenantId, Guid RepositoryId, Guid ItemId, DateTimeOffset ExpiresAt);
