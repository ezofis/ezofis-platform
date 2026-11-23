namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>
/// One-time migration: encrypts the plain secret fields (API keys, bearer tokens, passwords, ...) that connectors
/// stored in dbo."connector"."ConfigJson" before encryption existed. Dry run unless <c>apply</c> is true. Safe to
/// run again: values already encrypted are skipped. It reports counts only, never a value.
/// </summary>
public interface IConnectorSecretMigrationService
{
    Task<ConnectorSecretMigrationResult> MigrateTenantAsync(
        string tenantConnectionString, bool apply, CancellationToken cancellationToken = default);
}

/// <param name="Applied">True when changes were written (apply requested and a key is configured).</param>
/// <param name="KeyConfigured">False when ConnectorSecrets:Key is missing: nothing can be encrypted, so nothing is written.</param>
/// <param name="ConnectorsScanned">Connector rows read (deleted rows included: they still hold secrets).</param>
/// <param name="ConnectorsWithPlainSecrets">Rows that have at least one plain secret field.</param>
/// <param name="PlainSecretFields">Plain secret fields found (a dry run reports what a write would encrypt).</param>
/// <param name="FieldsEncrypted">Fields encrypted by this run (0 on a dry run).</param>
/// <param name="ConnectorsSkippedChanged">Rows left alone because they were edited while the run was going; run it again.</param>
public sealed record ConnectorSecretMigrationResult(
    bool Applied,
    bool KeyConfigured,
    int ConnectorsScanned,
    int ConnectorsWithPlainSecrets,
    int PlainSecretFields,
    int FieldsEncrypted,
    int ConnectorsSkippedChanged,
    IReadOnlyList<ConnectorSecretMigrationProviderCount> ByProvider);

/// <summary>Per provider code: how many connectors and fields were (or would be) encrypted.</summary>
public sealed record ConnectorSecretMigrationProviderCount(string ProviderCode, int Connectors, int Fields);
