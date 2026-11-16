using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Gives repository cloud storage providers what they need from a tenant connector: settings with secrets
/// decrypted, and a valid OAuth access token (refreshed under the per-connector lock in ConnectorOAuthService).
/// </summary>
internal sealed class StorageConnectorAccess : IStorageConnectorAccess
{
    private readonly IConnectorOAuthService _oauth;
    private readonly ITenantContext _tenantContext;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly ConnectorSecretProtector _secrets;

    public StorageConnectorAccess(
        IConnectorOAuthService oauth,
        ITenantContext tenantContext,
        ITenantConnectionProvider connectionProvider,
        ConnectorSecretProtector secrets)
    {
        _oauth = oauth;
        _tenantContext = tenantContext;
        _connectionProvider = connectionProvider;
        _secrets = secrets;
    }

    public async Task<StorageConnectorInfo> GetAsync(Guid connectorId, bool withAccessToken, CancellationToken cancellationToken = default)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? _tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        string providerCode;
        string status;
        string? configJson;
        string? email;

        await using (var connection = new NpgsqlConnection(connectionString))
        {
            await connection.OpenAsync(cancellationToken);
            await using var cmd = new NpgsqlCommand(
                """
                SELECT "ProviderCode", "OAuthStatus", "ConfigJson", "ExternalAccountEmail"
                FROM dbo."connector"
                WHERE "Id" = @Id AND "IsDeleted" = false;
                """,
                connection);
            cmd.Parameters.AddWithValue("@Id", connectorId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                throw new InvalidOperationException("The storage connector of this folder was deleted.");

            providerCode = StorageRef.NormalizeCode(reader.GetString(0));
            status = reader.IsDBNull(1) ? "Pending" : reader.GetString(1);
            configJson = reader.IsDBNull(2) ? null : ConnectorConfigSecrets.Reveal(reader.GetString(2), _secrets);
            email = reader.IsDBNull(3) ? null : reader.GetString(3);
        }

        string? accessToken = null;
        if (withAccessToken)
        {
            if (string.Equals(status, "NeedsReauth", StringComparison.OrdinalIgnoreCase)
                || string.Equals(status, "Revoked", StringComparison.OrdinalIgnoreCase))
                throw new StorageAuthExpiredException(providerCode, connectorId);

            try
            {
                accessToken = await _oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
            }
            catch (InvalidOperationException ex) when (ex is not StorageAuthExpiredException)
            {
                throw new StorageAuthExpiredException(providerCode, connectorId, ex.Message);
            }
        }

        return new StorageConnectorInfo(connectorId, providerCode, status, configJson, accessToken, email);
    }

    public async Task<string> RefreshAccessTokenAsync(Guid connectorId, CancellationToken cancellationToken = default)
    {
        try
        {
            await _oauth.RefreshAsync(connectorId, cancellationToken);
            return await _oauth.GetValidAccessTokenAsync(connectorId, cancellationToken);
        }
        catch (InvalidOperationException ex) when (ex is not StorageAuthExpiredException)
        {
            throw new StorageAuthExpiredException("connector", connectorId, ex.Message);
        }
    }
}
