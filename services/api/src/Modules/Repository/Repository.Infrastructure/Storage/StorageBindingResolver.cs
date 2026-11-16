using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Storage;

/// <summary>A storage binding: one repository."StorageProviders" row (provider + connector + root folder).</summary>
internal sealed record StorageBinding(
    Guid Id,
    string Code,
    Guid? ConnectorId,
    string? RootPath,
    string? ConfigJson);

/// <summary>Loads the binding a <see cref="StorageRef"/> points at. Cached for the request (the viewer reads many ranges).</summary>
internal sealed class StorageBindingResolver
{
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly Dictionary<Guid, StorageBinding> _cache = new();

    public StorageBindingResolver(ITenantConnectionProvider connectionProvider) =>
        _connectionProvider = connectionProvider;

    public async Task<StorageBinding> ResolveAsync(StorageRef storage, CancellationToken cancellationToken)
    {
        var code = StorageRef.NormalizeCode(storage.Code);
        if (storage.BindingId is not { } bindingId)
            throw new InvalidOperationException($"{StorageProviderNames.Display(code)} folder has no storage binding.");

        if (_cache.TryGetValue(bindingId, out var cached))
            return cached;

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        const string sql = """
            SELECT "Id", "Code", "ConnectorId", "RootPath", "ConfigJson"
            FROM repository."StorageProviders"
            WHERE "Id" = @Id AND "IsDeleted" = false;
            """;

        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Id", bindingId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                throw new InvalidOperationException("Storage binding not found for this folder.");

            var binding = new StorageBinding(
                reader.GetGuid(0),
                StorageRef.NormalizeCode(reader.GetString(1)),
                reader.IsDBNull(2) ? null : reader.GetGuid(2),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.IsDBNull(4) ? null : reader.GetString(4));
            _cache[bindingId] = binding;
            return binding;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            throw new InvalidOperationException(
                "Cloud storage is not set up on this tenant database yet: run scripts/postgres/AddRepositoryStorageBindings.sql.",
                ex);
        }
    }

    /// <summary>Makes an unsaved binding resolvable in this request (connection test before a folder exists).</summary>
    public void Use(StorageBinding binding) => _cache[binding.Id] = binding;

    /// <summary>The connector id a cloud binding must have.</summary>
    public static Guid RequireConnector(StorageBinding binding) =>
        binding.ConnectorId
        ?? throw new InvalidOperationException(
            $"This {StorageProviderNames.Display(binding.Code)} folder is not linked to a connected account.");
}
