using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Folder Trash. Delete sets repository."Repositories"."IsDeleted" = true (the folder leaves the folder list and
/// shows in Trash); restore sets it back. Permanent delete (only from Trash) first deletes every stored file of the
/// folder through <see cref="IRepositoryFileStorage"/> (EZOFIS blob, GCP, OneDrive, Google Drive), then removes the
/// database part in one transaction (see <see cref="RepositoryPurgePlan"/>).
/// </summary>
public sealed class RepositoryTrashService : IRepositoryTrashService
{
    /// <summary>Files deleted at the same time; same limit as the storage switch (Microsoft/Google rate limits).</summary>
    private const int Parallelism = 4;
    private const int MaxFailuresReturned = 50;

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IRepositoryStorageSeedService _storageSeed;
    private readonly IRepositoryFileStorage _fileStorage;
    private readonly IRepositoryStorageSwitchService _storageSwitch;
    private readonly ILogger<RepositoryTrashService> _logger;

    public RepositoryTrashService(
        ITenantConnectionProvider connectionProvider,
        IRepositoryStorageSeedService storageSeed,
        IRepositoryFileStorage fileStorage,
        IRepositoryStorageSwitchService storageSwitch,
        ILogger<RepositoryTrashService> logger)
    {
        _connectionProvider = connectionProvider;
        _storageSeed = storageSeed;
        _fileStorage = fileStorage;
        _storageSwitch = storageSwitch;
        _logger = logger;
    }

    public Task<bool> MoveToTrashAsync(Guid repositoryId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default) =>
        SetDeletedAsync(repositoryId, tenantId, userId, deleted: true, cancellationToken);

    public Task<bool> RestoreAsync(Guid repositoryId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default) =>
        SetDeletedAsync(repositoryId, tenantId, userId, deleted: false, cancellationToken);

    public async Task<RepositoryPurgeResult> PurgeAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        TrashedRepository? repo;
        await using (var connection = await OpenAsync(cancellationToken))
        {
            repo = await LoadTrashedAsync(connection, repositoryId, tenantId, cancellationToken);
            if (repo is null)
                return RepositoryPurgeResult.NotFound;

            var workflows = await CountLinkedWorkflowsAsync(connection, repositoryId, cancellationToken);
            if (workflows > 0)
                throw new InvalidOperationException(
                    $"This folder is used by {workflows} workflow(s). Change or delete those workflows first.");
        }

        if (await _storageSwitch.GetLatestAsync(repositoryId, tenantId, cancellationToken) is { Status: "Queued" or "Running" })
            throw new InvalidOperationException("A storage switch is still running for this folder. Try again when it has finished.");

        // 1. Stored files. Any failure stops here so no file is left behind without its folder.
        IReadOnlyList<(string FilePath, Guid StorageProviderId)> files;
        await using (var connection = await OpenAsync(cancellationToken))
            files = await ListStoredFilesAsync(connection, repo, tenantId, cancellationToken);

        var codes = (await _storageSeed.ListProvidersAsync(tenantId, cancellationToken))
            .ToDictionary(p => p.Id, p => StorageRef.NormalizeCode(p.Code));
        var failures = new System.Collections.Concurrent.ConcurrentBag<RepositoryPurgeFailure>();
        var deleted = 0;

        await Parallel.ForEachAsync(files, new ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = cancellationToken }, async (file, ct) =>
        {
            var storage = StorageRef.From(codes.TryGetValue(file.StorageProviderId, out var code) ? code : StorageRef.EzofisCode, file.StorageProviderId);
            try
            {
                await _fileStorage.DeleteAsync(tenantId, file.FilePath, storage, ct);
                Interlocked.Increment(ref deleted);
            }
            catch (FileNotFoundException)
            {
                Interlocked.Increment(ref deleted); // already gone
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Folder purge {RepositoryId}: could not delete {Path} ({Storage})", repositoryId, file.FilePath, storage);
                failures.Add(new RepositoryPurgeFailure(file.FilePath, ex.Message));
            }
        });

        if (!failures.IsEmpty)
        {
            _logger.LogWarning("Folder purge {RepositoryId} stopped: {Failed} of {Total} files could not be deleted", repositoryId, failures.Count, files.Count);
            return new RepositoryPurgeResult(true, false, deleted, failures.Take(MaxFailuresReturned).ToList());
        }

        // 2. Database: rows, per-folder tables and the folder row, all or nothing.
        await using (var connection = await OpenAsync(cancellationToken))
        {
            var existing = await ExistingTablesAsync(connection, cancellationToken);
            var statements = RepositoryPurgePlan.BuildCleanupSql(repo.ItemsTable, repo.StageTable, existing);
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);
            foreach (var sql in statements)
            {
                await using var cmd = new NpgsqlCommand(sql, connection, tx);
                cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                await cmd.ExecuteNonQueryAsync(cancellationToken);
            }
            await tx.CommitAsync(cancellationToken);
        }

        _logger.LogInformation("Folder {RepositoryId} deleted permanently ({Files} stored files removed)", repositoryId, deleted);
        return new RepositoryPurgeResult(true, true, deleted, []);
    }

    public async Task<RepositoryPurgePreview?> PreviewPurgeAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var repo = await LoadTrashedAsync(connection, repositoryId, tenantId, cancellationToken);
        if (repo is null)
            return null;

        string? blocked = null;
        var workflows = await CountLinkedWorkflowsAsync(connection, repositoryId, cancellationToken);
        if (workflows > 0)
            blocked = $"This folder is used by {workflows} workflow(s). Change or delete those workflows first.";
        else if (await _storageSwitch.GetLatestAsync(repositoryId, tenantId, cancellationToken) is { Status: "Queued" or "Running" })
            blocked = "A storage switch is still running for this folder. Try again when it has finished.";

        var files = await ListStoredFilesAsync(connection, repo, tenantId, cancellationToken);
        var (documents, first) = await CountDocumentsAsync(connection, repo, tenantId, cancellationToken);
        return new RepositoryPurgePreview(repositoryId, repo.Name, documents, files.Count, first, blocked);
    }

    // ---- helpers ------------------------------------------------------------------------------------------------

    internal const int PreviewFirst = 10;

    private sealed record TrashedRepository(string ItemsTable, string StageTable, Guid StorageProviderId, string Name = "");

    /// <summary>Documents of the folder (rows not marked deleted) and the first <see cref="PreviewFirst"/> of them, oldest first.</summary>
    private static async Task<(int Count, IReadOnlyList<RepositoryPurgePreviewItem> First)> CountDocumentsAsync(
        NpgsqlConnection connection, TrashedRepository repo, Guid tenantId, CancellationToken cancellationToken)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTable))
            throw new InvalidOperationException("Invalid folder table names.");
        var name = repo.ItemsTable.ToLowerInvariant();
        var existing = await ExistingTablesAsync(connection, cancellationToken);
        if (!existing.Contains($"repository.{name}"))
            return (0, []);

        var sql = $"""
            SELECT COUNT(*) FROM repository.{name} WHERE tenant_id = @TenantId AND is_deleted = false;
            SELECT id, file_name FROM repository.{name} WHERE tenant_id = @TenantId AND is_deleted = false
            ORDER BY created_at_utc, id LIMIT {PreviewFirst};
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        var count = await reader.ReadAsync(cancellationToken) ? Convert.ToInt32(reader.GetValue(0)) : 0;
        await reader.NextResultAsync(cancellationToken);
        var first = new List<RepositoryPurgePreviewItem>();
        while (await reader.ReadAsync(cancellationToken))
            first.Add(new RepositoryPurgePreviewItem(reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetString(1)));
        return (count, first);
    }

    private async Task<bool> SetDeletedAsync(Guid repositoryId, Guid tenantId, Guid? userId, bool deleted, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            UPDATE repository."Repositories"
            SET "IsDeleted" = @Deleted, "ModifiedAtUtc" = now(), "ModifiedBy" = COALESCE(@User, "ModifiedBy")
            WHERE "Id" = @Id AND "TenantId" = @TenantId AND "IsDeleted" = @WasDeleted;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Deleted", deleted);
        cmd.Parameters.AddWithValue("@WasDeleted", !deleted);
        cmd.Parameters.Add(new NpgsqlParameter("@User", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
        return await cmd.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    private static async Task<TrashedRepository?> LoadTrashedAsync(
        NpgsqlConnection connection, Guid repositoryId, Guid tenantId, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "ItemsTableName", "StageTableName", "StorageProviderId", "Name"
            FROM repository."Repositories"
            WHERE "Id" = @Id AND "TenantId" = @TenantId AND "IsDeleted" = true;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new TrashedRepository(reader.GetString(0), reader.GetString(1), reader.GetGuid(2), reader.IsDBNull(3) ? "" : reader.GetString(3));
    }

    /// <summary>Workflows (not deleted) that archive into this folder. workflow."Workflows"."RepositoryId" is text.</summary>
    private static async Task<int> CountLinkedWorkflowsAsync(NpgsqlConnection connection, Guid repositoryId, CancellationToken cancellationToken)
    {
        var existing = await ExistingTablesAsync(connection, cancellationToken);
        if (!existing.Contains("workflow.Workflows"))
            return 0;
        const string sql = """
            SELECT COUNT(*) FROM workflow."Workflows"
            WHERE "IsDeleted" = false AND lower(trim("RepositoryId"::text)) = @Id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", repositoryId.ToString("D"));
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken));
    }

    /// <summary>Every stored file of the folder: all item versions (deleted ones too), drafts and history rows.</summary>
    private static async Task<IReadOnlyList<(string FilePath, Guid StorageProviderId)>> ListStoredFilesAsync(
        NpgsqlConnection connection, TrashedRepository repo, Guid tenantId, CancellationToken cancellationToken)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTable) || !RepositorySqlHelper.IsValidStageTableName(repo.StageTable))
            throw new InvalidOperationException("Invalid folder table names.");

        var existing = await ExistingTablesAsync(connection, cancellationToken);
        var rows = new List<(string?, Guid?)>();
        foreach (var table in new[] { repo.ItemsTable, repo.StageTable, $"{repo.ItemsTable}_history" })
        {
            var name = table.ToLowerInvariant();
            if (!existing.Contains($"repository.{name}"))
                continue;

            var sql = $"""
                SELECT DISTINCT file_path, storage_provider_id
                FROM repository.{name}
                WHERE tenant_id = @TenantId AND COALESCE(file_path, '') <> '';
                """;
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                rows.Add((reader.IsDBNull(0) ? null : reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetGuid(1)));
        }
        return RepositoryPurgePlan.DistinctFiles(rows, repo.StorageProviderId);
    }

    /// <summary>"schema.table" for the tables a purge may touch (unquoted names keep their stored case).</summary>
    private static async Task<IReadOnlySet<string>> ExistingTablesAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT table_schema || '.' || table_name FROM information_schema.tables
            WHERE table_schema IN ('repository', 'dms', 'workflow');
            """;
        var set = new HashSet<string>(StringComparer.Ordinal);
        await using var cmd = new NpgsqlCommand(sql, connection);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            set.Add(reader.GetString(0));
        return set;
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }
}
