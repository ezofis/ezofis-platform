namespace SaaSApp.Repository.Application.Contracts;

/// <summary>
/// What a cloud storage provider needs from a tenant connector (dbo."connector"): its code, its settings with
/// secrets decrypted, and a valid OAuth access token. Implemented by the Workflow module (which owns connectors),
/// so the Repository module needs no reference to it.
/// </summary>
public interface IStorageConnectorAccess
{
    /// <summary>Loads the connector; refreshes its OAuth token first when <paramref name="withAccessToken"/>.</summary>
    /// <exception cref="StorageAuthExpiredException">The connector must be reconnected.</exception>
    Task<StorageConnectorInfo> GetAsync(Guid connectorId, bool withAccessToken, CancellationToken cancellationToken = default);

    /// <summary>Forces a token refresh after the provider rejected the current token (401).</summary>
    Task<string> RefreshAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default);
}

/// <summary>Checks that a cloud connector can store folder documents (write, read back, delete a check file).</summary>
public interface IRepositoryStorageConnectionTester
{
    Task<StorageConnectionTestResult> TestAsync(
        Guid tenantId,
        string storageProviderCode,
        Guid storageConnectorId,
        CancellationToken cancellationToken = default);
}

public sealed record StorageConnectionTestResult(bool Succeeded, string? Error);

public sealed record StorageConnectionTestRequest(string? StorageProviderCode, Guid? StorageConnectorId);

/// <param name="ConfigJson">Connector settings with secrets decrypted (for example GCP bucket + service-account key).</param>
/// <param name="AccessToken">Valid OAuth access token, or null when not asked for / not an OAuth connector.</param>
public sealed record StorageConnectorInfo(
    Guid Id,
    string ProviderCode,
    string OAuthStatus,
    string? ConfigJson,
    string? AccessToken,
    string? ExternalAccountEmail);

/// <summary>The cloud account behind a folder needs to be reconnected (consent revoked, refresh token expired).</summary>
public sealed class StorageAuthExpiredException : InvalidOperationException
{
    public StorageAuthExpiredException(string providerCode, Guid? connectorId, string? detail = null)
        : base($"Reconnect {StorageProviderNames.Display(providerCode)} to keep using this folder."
            + (string.IsNullOrWhiteSpace(detail) ? string.Empty : $" ({detail})"))
    {
        ProviderCode = providerCode;
        ConnectorId = connectorId;
    }

    public string ProviderCode { get; }
    public Guid? ConnectorId { get; }
}

/// <summary>The customer's cloud storage is full or over quota.</summary>
public sealed class StorageQuotaException : InvalidOperationException
{
    public StorageQuotaException(string providerCode)
        : base($"{StorageProviderNames.Display(providerCode)} storage is full.") =>
        ProviderCode = providerCode;

    public string ProviderCode { get; }
}

public static class StorageProviderNames
{
    public const string Ezofis = "EZOFIS";
    public const string Gcp = "GCP";
    public const string OneDrive = "ONEDRIVE";
    public const string GoogleDrive = "GOOGLE_DRIVE";
    public const string OnPremShare = "ONPREM_SHARE";

    public static string Display(string? code) => StorageRef.NormalizeCode(code) switch
    {
        Gcp => "GCP Storage",
        OneDrive => "OneDrive",
        GoogleDrive => "Google Drive",
        OnPremShare => "On-premise share",
        _ => "EZOFIS storage"
    };
}

/// <summary>
/// EZOFIS's own Google service account for GCP buckets: customers grant its email access to their bucket instead of
/// uploading a key. Not configured on a server without the key setting; the folder wizard then asks for a key.
/// </summary>
public interface IGcpPlatformAccountInfo
{
    bool IsConfigured { get; }

    /// <summary>The service account's email (client_email), shown to customers to grant on their bucket.</summary>
    string? Email { get; }
}
