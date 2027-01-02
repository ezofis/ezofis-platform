using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Services;

public sealed class RepositoryStorageSeedService : IRepositoryStorageSeedService
{
    private static readonly (string Code, string Name)[] Defaults =
    [
        ("EZOFIS", "EZOFIS Storage"),
        ("GCP", "Google Cloud Storage"),
        ("ONEDRIVE", "Microsoft OneDrive")
    ];

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IRepositorySchemaService _schemaService;
    private readonly IStorageConnectorAccess _connectors;
    private readonly ITenantDisplayResolver _tenantNames;

    public RepositoryStorageSeedService(
        ITenantConnectionProvider connectionProvider,
        IRepositorySchemaService schemaService,
        IStorageConnectorAccess connectors,
        ITenantDisplayResolver tenantNames)
    {
        _connectionProvider = connectionProvider;
        _schemaService = schemaService;
        _connectors = connectors;
        _tenantNames = tenantNames;
    }

    public Task EnsureDefaultProvidersAsync(Guid tenantId, Guid? createdBy, CancellationToken cancellationToken = default)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        return EnsureDefaultProvidersAsync(connectionString, tenantId, createdBy, cancellationToken);
    }

    public async Task EnsureDefaultProvidersAsync(string connectionString, Guid tenantId, Guid? createdBy, CancellationToken cancellationToken = default)
    {
        await _schemaService.ApplyBaseSchemaAsync(connectionString, cancellationToken);

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        foreach (var (code, name) in Defaults)
        {
            const string sql = """
                INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name", "CreatedBy")
                SELECT @TenantId, @Code, @Name, @CreatedBy
                WHERE NOT EXISTS (
                    SELECT 1 FROM repository."StorageProviders"
                    WHERE "TenantId" = @TenantId AND "Code" = @Code AND "IsDeleted" = false);
                """;

            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@Code", code);
            cmd.Parameters.AddWithValue("@Name", name);
            cmd.Parameters.AddWithValue("@CreatedBy", (object?)createdBy ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    public async Task<IReadOnlyList<StorageProviderDto>> ListProvidersAsync(Guid tenantId, CancellationToken cancellationToken = default)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        const string sql = """
            SELECT "Id", "Code", "Name", "IsActive"
            FROM repository."StorageProviders"
            WHERE "TenantId" = @TenantId AND "IsDeleted" = false
            ORDER BY "Code";
            """;

        var list = new List<StorageProviderDto>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            list.Add(new StorageProviderDto(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetBoolean(3)));
        }

        return list;
    }

    public async Task<Guid> ResolveStorageProviderIdAsync(
        Guid tenantId,
        Guid? storageProviderId,
        string? storageProviderCode,
        CancellationToken cancellationToken = default)
    {
        var hasId = storageProviderId is { } id && id != Guid.Empty;

        // Id alone (uploads: the repository's own StorageProviderId): trusted as before, no extra query.
        if (hasId && string.IsNullOrWhiteSpace(storageProviderCode))
            return storageProviderId!.Value;

        if (string.IsNullOrWhiteSpace(storageProviderCode))
            throw new ArgumentException("Either storageProviderId (GUID) or storageProviderCode (e.g. EZOFIS) is required.");

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        // ONE_DRIVE (web) and ONEDRIVE (seeded) are the same provider.
        var code = StorageRef.NormalizeCode(storageProviderCode);

        // Id and code together: a real provider row of this tenant wins, as before. The folder wizard sends
        // the cloud *connector* id here, which is not a StorageProviders row and used to end up in
        // Repositories.StorageProviderId (an FK to that table); then the code decides.
        if (hasId && await TryGetProviderCodeAsync(connection, tenantId, storageProviderId!.Value, cancellationToken) != null)
            return storageProviderId!.Value;

        var resolved = await TryResolveProviderIdAsync(connection, tenantId, code, cancellationToken);
        if (resolved is not null)
            return resolved.Value;

        // First create-repository call: seed EZOFIS / GCP / ONEDRIVE if none exist yet.
        // Back to the pool before the next call opens its own: tenant pools are small.
        await connection.CloseAsync();
        await EnsureDefaultProvidersAsync(connectionString, tenantId, createdBy: null, cancellationToken);
        await connection.OpenAsync(cancellationToken);
        resolved = await TryResolveProviderIdAsync(connection, tenantId, code, cancellationToken);
        if (resolved is not null)
            return resolved.Value;

        throw new InvalidOperationException(
            $"Storage provider '{storageProviderCode}' not found. Use EZOFIS, GCP, or ONEDRIVE, or pass storageProviderId from GET /api/repositories/storage-providers.");
    }

    public async Task<Guid> ResolveStorageBindingAsync(
        Guid tenantId,
        Guid? storageProviderId,
        string? storageProviderCode,
        Guid? storageConnectorId,
        Guid? createdBy,
        CancellationToken cancellationToken = default)
    {
        var code = string.IsNullOrWhiteSpace(storageProviderCode) ? null : StorageRef.NormalizeCode(storageProviderCode);
        if (code == null)
            return await ResolveStorageProviderIdAsync(tenantId, storageProviderId, storageProviderCode, cancellationToken);
        // EZOFIS has one built-in row per tenant; ignore a passed id (it may be the folder's current cloud binding).
        if (code == StorageRef.EzofisCode)
            return await ResolveStorageProviderIdAsync(tenantId, null, code, cancellationToken);

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        try
        {
            // An existing binding id of this provider that already names its connector: keep it.
            if (storageConnectorId is null && storageProviderId is { } givenId && givenId != Guid.Empty)
            {
                var existing = await TryGetBindingAsync(connection, tenantId, givenId, cancellationToken);
                if (existing is { } row && row.Code == code && row.ConnectorId is { } boundConnector)
                    return await ValidateAndReturnAsync(row.Id, boundConnector);
                if (existing == null)
                    storageConnectorId = givenId; // older folder wizard: the connector id came as storageProviderId
            }

            if (storageConnectorId is not { } connectorId || connectorId == Guid.Empty)
                throw new InvalidOperationException($"Connect a {StorageProviderNames.Display(code)} account for this folder first.");

            var connectorInfo = await ValidateConnectorAsync(code, connectorId, cancellationToken);

            // New folders store under the tenant's own folder (e.g. OneDrive EZOFIS/Acme Ltd/...), so tenants sharing one
            // cloud account keep their files apart. Bindings made before this have no RootPath; folders on them keep it.
            var tenantName = await _tenantNames.ResolveAsync(tenantId, cancellationToken);
            var rootPath = Storage.Cloud.CloudPaths.TenantRootPath(code, connectorInfo.ConfigJson, tenantName);

            const string find = """
                SELECT "Id" FROM repository."StorageProviders"
                WHERE "TenantId" = @TenantId AND "Code" = @Code AND "ConnectorId" = @ConnectorId
                  AND "RootPath" = @RootPath AND "IsDeleted" = false
                LIMIT 1;
                """;
            await using (var cmd = new NpgsqlCommand(find, connection))
            {
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                cmd.Parameters.AddWithValue("@Code", code);
                cmd.Parameters.AddWithValue("@ConnectorId", connectorId);
                cmd.Parameters.AddWithValue("@RootPath", rootPath);
                if (await cmd.ExecuteScalarAsync(cancellationToken) is Guid found)
                    return found;
            }

            const string insert = """
                INSERT INTO repository."StorageProviders" ("TenantId", "Code", "Name", "ConnectorId", "RootPath", "CreatedBy")
                VALUES (@TenantId, @Code, @Name, @ConnectorId, @RootPath, @CreatedBy)
                ON CONFLICT DO NOTHING
                RETURNING "Id";
                """;
            await using (var cmd = new NpgsqlCommand(insert, connection))
            {
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                cmd.Parameters.AddWithValue("@Code", code);
                cmd.Parameters.AddWithValue("@Name", StorageProviderNames.Display(code));
                cmd.Parameters.AddWithValue("@ConnectorId", connectorId);
                cmd.Parameters.AddWithValue("@RootPath", rootPath);
                cmd.Parameters.AddWithValue("@CreatedBy", (object?)createdBy ?? DBNull.Value);
                if (await cmd.ExecuteScalarAsync(cancellationToken) is Guid created)
                    return created;
            }

            // Lost a race with a parallel create: the row exists now.
            await using (var cmd = new NpgsqlCommand(find, connection))
            {
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                cmd.Parameters.AddWithValue("@Code", code);
                cmd.Parameters.AddWithValue("@ConnectorId", connectorId);
                cmd.Parameters.AddWithValue("@RootPath", rootPath);
                return await cmd.ExecuteScalarAsync(cancellationToken) as Guid?
                    ?? throw new InvalidOperationException("Storage binding could not be created.");
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            throw new InvalidOperationException(
                "Cloud storage is not set up on this tenant database yet: run scripts/postgres/AddRepositoryStorageBindings.sql.",
                ex);
        }

        async Task<Guid> ValidateAndReturnAsync(Guid bindingId, Guid connector)
        {
            await ValidateConnectorAsync(code!, connector, cancellationToken);
            return bindingId;
        }
    }

    /// <summary>The connector must be this provider's and usable now (connected, or a GCP service-account key).</summary>
    private async Task<StorageConnectorInfo> ValidateConnectorAsync(string code, Guid connectorId, CancellationToken cancellationToken)
    {
        var info = await _connectors.GetAsync(connectorId, withAccessToken: false, cancellationToken);
        if (!string.Equals(StorageRef.NormalizeCode(info.ProviderCode), code, StringComparison.Ordinal))
            throw new InvalidOperationException(
                $"The selected connector is a {StorageProviderNames.Display(info.ProviderCode)} connector, not {StorageProviderNames.Display(code)}.");

        var hasServiceAccountKey = code == StorageProviderNames.Gcp
            && (Storage.Cloud.GcpPlatformAccount.IsUsedBy(info.ConfigJson)
                || !string.IsNullOrWhiteSpace(Storage.Cloud.CloudPaths.ReadSetting(info.ConfigJson, "serviceAccountKey")));
        if (code == StorageProviderNames.Gcp && string.IsNullOrWhiteSpace(Storage.Cloud.CloudPaths.ReadSetting(info.ConfigJson, "bucket")))
            throw new InvalidOperationException("The GCP Storage connector has no bucket set.");

        if (code == StorageProviderNames.OnPremShare)
        {
            // No OAuth: the share is reached with the connector's own settings (checked by the connection test).
            if (string.IsNullOrWhiteSpace(Storage.Cloud.CloudPaths.ReadSetting(info.ConfigJson, "path")))
                throw new InvalidOperationException("The on-premise share has no path set.");
            return info;
        }

        if (!hasServiceAccountKey)
            await _connectors.GetAsync(connectorId, withAccessToken: true, cancellationToken); // throws when it needs reconnecting
        return info;
    }

    private static async Task<(Guid Id, string Code, Guid? ConnectorId)?> TryGetBindingAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        Guid id,
        CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT "Id", "Code", "ConnectorId" FROM repository."StorageProviders"
            WHERE "Id" = @Id AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """,
            connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return (reader.GetGuid(0), StorageRef.NormalizeCode(reader.GetString(1)), reader.IsDBNull(2) ? null : reader.GetGuid(2));
    }

    private static async Task<string?> TryGetProviderCodeAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        Guid providerId,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "Code" FROM repository."StorageProviders"
            WHERE "Id" = @Id AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", providerId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await cmd.ExecuteScalarAsync(cancellationToken) as string;
    }

    private static async Task<Guid?> TryResolveProviderIdAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        string code,
        CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "Id" FROM repository."StorageProviders"
            WHERE "TenantId" = @TenantId AND "IsDeleted" = false AND UPPER("Code") = UPPER(@Code);
            """;

        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Code", code);
        var result = await cmd.ExecuteScalarAsync(cancellationToken);
        if (result is Guid g)
            return g;
        if (result is not null && Guid.TryParse(result.ToString(), out var parsed))
            return parsed;
        return null;
    }
}
