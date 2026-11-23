using Npgsql;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>Connector rows as the migration reads and writes them (a seam so the logic can be tested on a fake).</summary>
public interface IConnectorConfigStore
{
    Task<IReadOnlyList<ConnectorConfigRow>> ListAsync(CancellationToken cancellationToken);

    /// <summary>Writes <paramref name="newJson"/> only while the stored value is still <paramref name="expectedJson"/>.</summary>
    Task<bool> TryReplaceAsync(Guid id, string expectedJson, string newJson, CancellationToken cancellationToken);
}

public sealed record ConnectorConfigRow(Guid Id, string ProviderCode, string? ConfigJson);

public sealed class ConnectorSecretMigrationService : IConnectorSecretMigrationService
{
    private readonly ConnectorSecretProtector _secrets;

    public ConnectorSecretMigrationService(ConnectorSecretProtector secrets) => _secrets = secrets;

    public Task<ConnectorSecretMigrationResult> MigrateTenantAsync(
        string tenantConnectionString, bool apply, CancellationToken cancellationToken = default) =>
        RunAsync(new NpgsqlConnectorConfigStore(tenantConnectionString), apply, cancellationToken);

    public async Task<ConnectorSecretMigrationResult> RunAsync(
        IConnectorConfigStore store, bool apply, CancellationToken cancellationToken = default)
    {
        var write = apply && _secrets.IsEnabled;
        var rows = await store.ListAsync(cancellationToken);

        int withPlain = 0, plainFields = 0, encrypted = 0, skipped = 0;
        var byProvider = new Dictionary<string, (int Connectors, int Fields)>(StringComparer.OrdinalIgnoreCase);

        foreach (var row in rows)
        {
            var rules = ConnectorSecretRules.For(row.ProviderCode);
            var updated = ConnectorConfigSecrets.EncryptPlainSecrets(row.ConfigJson, _secrets, rules, out var count);
            if (count == 0)
                continue;

            withPlain++;
            plainFields += count;
            var key = string.IsNullOrWhiteSpace(row.ProviderCode) ? "(none)" : row.ProviderCode.ToUpperInvariant();
            byProvider.TryGetValue(key, out var sofar);
            byProvider[key] = (sofar.Connectors + 1, sofar.Fields + count);

            if (!write || updated == null || row.ConfigJson == null)
                continue;

            if (await store.TryReplaceAsync(row.Id, row.ConfigJson, updated, cancellationToken))
                encrypted += count;
            else
                skipped++;
        }

        return new ConnectorSecretMigrationResult(
            Applied: write,
            KeyConfigured: _secrets.IsEnabled,
            ConnectorsScanned: rows.Count,
            ConnectorsWithPlainSecrets: withPlain,
            PlainSecretFields: plainFields,
            FieldsEncrypted: encrypted,
            ConnectorsSkippedChanged: skipped,
            ByProvider: byProvider
                .OrderBy(p => p.Key, StringComparer.Ordinal)
                .Select(p => new ConnectorSecretMigrationProviderCount(p.Key, p.Value.Connectors, p.Value.Fields))
                .ToList());
    }
}

/// <summary>dbo."connector" of one tenant database. A tenant without that table has nothing to migrate.</summary>
internal sealed class NpgsqlConnectorConfigStore : IConnectorConfigStore
{
    private readonly string _connectionString;

    public NpgsqlConnectorConfigStore(string connectionString) => _connectionString = connectionString;

    public async Task<IReadOnlyList<ConnectorConfigRow>> ListAsync(CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);

        await using (var check = new NpgsqlCommand(
            """
            SELECT COUNT(1) FROM information_schema.columns
            WHERE table_schema = 'dbo' AND table_name = 'connector' AND column_name = 'ConfigJson';
            """, connection))
        {
            if (Convert.ToInt64(await check.ExecuteScalarAsync(cancellationToken)) == 0)
                return [];
        }

        var rows = new List<ConnectorConfigRow>();
        await using var cmd = new NpgsqlCommand(
            """SELECT "Id", "ProviderCode", "ConfigJson" FROM dbo."connector" WHERE "ConfigJson" IS NOT NULL;""", connection);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            rows.Add(new ConnectorConfigRow(
                reader.GetGuid(0),
                reader.IsDBNull(1) ? string.Empty : reader.GetString(1),
                reader.GetString(2)));
        }

        return rows;
    }

    public async Task<bool> TryReplaceAsync(Guid id, string expectedJson, string newJson, CancellationToken cancellationToken)
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        // Compare-and-set: a connector edited while the run was going is skipped (run again), never overwritten.
        await using var cmd = new NpgsqlCommand(
            """UPDATE dbo."connector" SET "ConfigJson" = @New WHERE "Id" = @Id AND "ConfigJson" = @Expected;""", connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@New", newJson);
        cmd.Parameters.AddWithValue("@Expected", expectedJson);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) == 1;
    }
}
