using System.Globalization;
using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Storage;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Where an item belongs, from its field values: the same folder segments and archive file name an
/// archive upload would pick (<see cref="RepositoryFolderService.ResolveFolderNames"/>,
/// <see cref="RepositoryArchiveFileNameResolver.ResolveArchiveBaseFileName"/>).
/// </summary>
internal static class RepositoryItemRefilePlanner
{
    public sealed record Plan(
        bool NeedsMove,
        IReadOnlyList<string> FolderNames,
        string ArchiveBaseFileName);

    public static Plan Build(
        IReadOnlyList<RepositoryFieldDto> fields,
        IReadOnlyDictionary<string, string> metadata,
        IReadOnlyList<string> currentFolderNames,
        string currentFileName)
    {
        var folderFields = RepositoryFolderStructureHelper.OrderFolderFields(
            fields.Where(f => f.IncludeInFolderStructure));
        var targetFolderNames = folderFields.Count == 0
            ? new List<string>()
            : RepositoryFolderService.ResolveFolderNames(
                RepositoryArchiveFileNameResolver.PathFolderFields(fields, folderFields),
                metadata,
                allowIncompleteFolderMetadata: true,
                out _);

        // The current name stands in for the upload name: it keeps the extension, and a
        // repository whose naming field is the upload's own file name keeps it unchanged.
        var archiveBaseFileName = RepositoryArchiveFileNameResolver.ResolveArchiveBaseFileName(
            fields,
            metadata,
            RepositoryFilePathHelper.GetBaseFileName(currentFileName));

        // Folder rows are matched ignoring case (RepositoryFolderService.FindOrCreateFolderAsync).
        var sameFolder = targetFolderNames.SequenceEqual(currentFolderNames, StringComparer.OrdinalIgnoreCase);
        var sameName = RepositoryItemVersionMatcher.IsSameFile(currentFileName, archiveBaseFileName);

        return new Plan(!(sameFolder && sameName), targetFolderNames, archiveBaseFileName);
    }

    /// <summary>Field value as folder/name text, same formatting as a re-upload of the item.</summary>
    public static string? FormatValue(object? raw) => raw switch
    {
        null or DBNull => null,
        DateTime dt => dt.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        DateOnly d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        DateTimeOffset dto => dto.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        _ => raw.ToString()
    };
}

public sealed class RepositoryItemRefileService : IRepositoryItemRefileService
{
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryStorageSeedService _storageSeed;
    private readonly IRepositoryFileStorage _fileStorage;
    private readonly IRepositoryFolderService _folderService;
    private readonly ILogger<RepositoryItemRefileService> _logger;

    public RepositoryItemRefileService(
        ITenantConnectionProvider connectionProvider,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryStorageSeedService storageSeed,
        IRepositoryFileStorage fileStorage,
        IRepositoryFolderService folderService,
        ILogger<RepositoryItemRefileService> logger)
    {
        _connectionProvider = connectionProvider;
        _provisioner = provisioner;
        _storageSeed = storageSeed;
        _fileStorage = fileStorage;
        _folderService = folderService;
        _logger = logger;
    }

    public async Task<RepositoryItemRefileResult?> RefileAsync(
        Guid repositoryId,
        Guid tenantId,
        Guid itemId,
        Guid? userId,
        CancellationToken cancellationToken = default)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo == null || !RepositorySqlHelper.IsValidItemsTableName(repo.ItemsTableName))
            return null;

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await RepositoryItemVersionResolver.EnsureFileVersionColumnAsync(connection, repo.ItemsTableName, cancellationToken);

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);

        // Row lock: AP posts metadata more than once; two refiles of one item must not race.
        var item = await LoadItemForUpdateAsync(connection, tx, repo, tenantId, repositoryId, itemId, cancellationToken);
        if (item == null)
            return null;

        var unchanged = new RepositoryItemRefileResult(
            itemId, false, item.FileName, item.FilePath, item.FileVersion, item.FolderId, null);
        if (string.IsNullOrWhiteSpace(item.FilePath) || string.IsNullOrWhiteSpace(item.FileName))
            return unchanged;

        var currentFolderNames = await LoadFolderChainNamesAsync(connection, tx, item.FolderId, cancellationToken);
        var plan = RepositoryItemRefilePlanner.Build(repo.Fields, item.Metadata, currentFolderNames, item.FileName);
        if (!plan.NeedsMove)
        {
            await tx.CommitAsync(cancellationToken);
            return unchanged;
        }

        Guid? leafFolderId = null;
        var folderNames = plan.FolderNames;
        var repositoryName = repo.Name;
        if (plan.FolderNames.Count > 0)
        {
            var folderPath = await _folderService.ResolveOrCreateFolderPathAsync(
                repositoryId,
                tenantId,
                item.Metadata,
                userId,
                cancellationToken,
                allowIncompleteFolderMetadata: true);
            if (folderPath != null)
            {
                leafFolderId = folderPath.LeafFolderId == Guid.Empty ? null : folderPath.LeafFolderId;
                folderNames = folderPath.FolderNames;
                repositoryName = folderPath.RepositoryName;
            }
        }

        // Same folder + same name as another file there: this item becomes its next version.
        var versionStrategy = repo.VersionStrategy;
        var baseFileName = RepositoryVersionStrategy.FamilyBaseName(plan.ArchiveBaseFileName, versionStrategy);
        var (fileVersion, existingVersionIds) = await RepositoryItemVersionResolver.ResolveVersionAsync(
            connection,
            repo.ItemsTableName,
            tenantId,
            repositoryId,
            leafFolderId,
            baseFileName,
            versionStrategy,
            cancellationToken,
            excludeItemId: itemId,
            transaction: tx);

        var newFileName = RepositoryVersionStrategy.BuildFileName(
            baseFileName, fileVersion, versionStrategy, DateTime.UtcNow);
        var targetPath = RepositoryVersionStrategy.BuildArchivePath(
            repositoryName,
            folderNames,
            plan.ArchiveBaseFileName,
            newFileName,
            fileVersion,
            versionStrategy);

        var providers = await _storageSeed.ListProvidersAsync(tenantId, cancellationToken);
        var provider = providers.FirstOrDefault(p => p.Id == item.StorageProviderId);
        if (provider == null)
        {
            _logger.LogWarning(
                "Refile skipped for item {ItemId}: storage provider {ProviderId} not found.",
                itemId,
                item.StorageProviderId);
            return unchanged;
        }

        var storage = StorageRef.From(provider.Code, item.StorageProviderId);
        var newPath = string.Equals(targetPath, item.FilePath, StringComparison.Ordinal)
            ? item.FilePath
            : await _fileStorage.CopyAsync(tenantId, item.FilePath, targetPath, storage, cancellationToken);

        var versionedFileName = RepositoryFilePathHelper.EnsureFileNameHasExtension(
            newFileName,
            item.FileType,
            newPath);

        await UpdateItemLocationAsync(
            connection, tx, repo, itemId, leafFolderId, newPath, versionedFileName, fileVersion, userId, cancellationToken);
        if (RepositoryVersionStrategy.IsReplace(versionStrategy))
        {
            await RepositoryItemVersionResolver.TrashReplacedItemsAsync(
                connection, repo.ItemsTableName, tenantId, repositoryId, existingVersionIds, userId, cancellationToken, tx);
        }

        await tx.CommitAsync(cancellationToken);

        if (!string.Equals(newPath, item.FilePath, StringComparison.Ordinal))
            await TryDeleteOldFileAsync(
                connection, repo, tenantId, item.FilePath, newPath, currentFolderNames.Count, storage, itemId, cancellationToken);

        _logger.LogInformation(
            "Refiled repository item {ItemId}: {OldPath} -> {NewPath} (version {Version}).",
            itemId,
            item.FilePath,
            newPath,
            fileVersion);

        return new RepositoryItemRefileResult(
            itemId, true, versionedFileName, newPath, fileVersion, leafFolderId, item.FilePath);
    }

    private sealed record ItemRow(
        Guid? FolderId,
        string FileName,
        string FilePath,
        string? FileType,
        int FileVersion,
        Guid StorageProviderId,
        IReadOnlyDictionary<string, string> Metadata);

    private static async Task<ItemRow?> LoadItemForUpdateAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction tx,
        RepositoryDetailDto repo,
        Guid tenantId,
        Guid repositoryId,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
        var sql = $"""
            SELECT *
            FROM {table}
            WHERE id = @ItemId
              AND tenant_id = @TenantId
              AND repository_id = @RepositoryId
              AND is_deleted = false
            FOR UPDATE;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;

        var values = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < reader.FieldCount; i++)
            values[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);

        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var field in repo.Fields)
        {
            var column = (string.IsNullOrWhiteSpace(field.SqlColumnName) ? field.Name : field.SqlColumnName)?.Trim();
            if (string.IsNullOrWhiteSpace(column))
                continue;
            if (!values.TryGetValue(column, out var raw)
                && !values.TryGetValue(RepositorySqlHelper.ToPhysicalName(column), out raw)
                && !values.TryGetValue(RepositorySqlHelper.SanitizeColumnName(column), out raw))
                continue;
            var text = RepositoryItemRefilePlanner.FormatValue(raw);
            if (!string.IsNullOrWhiteSpace(text))
                metadata[column] = text;
        }

        string Text(string column) =>
            values.TryGetValue(column, out var v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) ?? string.Empty : string.Empty;

        return new ItemRow(
            values.TryGetValue("folder_id", out var folder) && folder is Guid folderId ? folderId : null,
            Text("file_name"),
            Text("file_path"),
            values.TryGetValue("file_type", out var type) ? type as string : null,
            values.TryGetValue("file_version", out var version) && version != null ? Math.Max(1, Convert.ToInt32(version, CultureInfo.InvariantCulture)) : 1,
            values.TryGetValue("storage_provider_id", out var provider) && provider is Guid providerId ? providerId : repo.StorageProviderId,
            metadata);
    }

    /// <summary>Folder names from the repository root down to <paramref name="folderId"/>.</summary>
    private static async Task<IReadOnlyList<string>> LoadFolderChainNamesAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction tx,
        Guid? folderId,
        CancellationToken cancellationToken)
    {
        if (folderId is not Guid id || id == Guid.Empty)
            return Array.Empty<string>();

        const string sql = """
            WITH RECURSIVE chain AS (
                SELECT "Id", "ParentId", "Name", 0 AS depth
                FROM repository."Folders"
                WHERE "Id" = @FolderId
                UNION ALL
                SELECT f."Id", f."ParentId", f."Name", c.depth + 1
                FROM repository."Folders" f
                JOIN chain c ON f."Id" = c."ParentId"
                WHERE c.depth < 64
            )
            SELECT "Name" FROM chain ORDER BY depth DESC;
            """;

        var names = new List<string>();
        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.Add(new NpgsqlParameter("FolderId", NpgsqlDbType.Uuid) { Value = id });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            names.Add(reader.IsDBNull(0) ? string.Empty : reader.GetString(0));
        return names;
    }

    private static async Task UpdateItemLocationAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction tx,
        RepositoryDetailDto repo,
        Guid itemId,
        Guid? folderId,
        string filePath,
        string fileName,
        int fileVersion,
        Guid? userId,
        CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
        var sql = $"""
            UPDATE {table}
            SET folder_id = @FolderId,
                file_path = @FilePath,
                file_name = @FileName,
                file_version = @FileVersion,
                modified_at_utc = now(),
                modified_by = COALESCE(@ModifiedBy, modified_by)
            WHERE id = @ItemId;
            """;

        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.Add(new NpgsqlParameter("FolderId", NpgsqlDbType.Uuid) { Value = (object?)folderId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@FilePath", filePath);
        cmd.Parameters.AddWithValue("@FileName", fileName);
        cmd.Parameters.AddWithValue("@FileVersion", fileVersion);
        cmd.Parameters.Add(new NpgsqlParameter("ModifiedBy", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>
    /// Deletes the old file unless another row still points at it, then the folders it leaves empty (the
    /// "Inbox" placeholders on OneDrive / Google Drive; blob and GCP have no empty folders to leave). Best-effort.
    /// </summary>
    private async Task TryDeleteOldFileAsync(
        NpgsqlConnection connection,
        RepositoryDetailDto repo,
        Guid tenantId,
        string oldPath,
        string newPath,
        int oldFolderLevels,
        StorageRef storage,
        Guid itemId,
        CancellationToken cancellationToken)
    {
        try
        {
            var table = RepositorySqlHelper.QualifiedItemsTable(repo.ItemsTableName);
            await using var cmd = new NpgsqlCommand(
                $"SELECT EXISTS (SELECT 1 FROM {table} WHERE file_path = @Path AND id <> @ItemId);",
                connection);
            cmd.Parameters.AddWithValue("@Path", oldPath);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            if (await cmd.ExecuteScalarAsync(cancellationToken) is true)
                return;

            await _fileStorage.DeleteAsync(tenantId, oldPath, storage, cancellationToken);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Refile of item {ItemId}: old file {OldPath} was not deleted.", itemId, oldPath);
            return;
        }

        if (oldFolderLevels <= 0)
            return;
        try
        {
            await _fileStorage.DeleteEmptyParentFoldersAsync(tenantId, oldPath, oldFolderLevels, storage, cancellationToken, keepPath: newPath);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Refile of item {ItemId}: empty folders above {OldPath} were not removed.", itemId, oldPath);
        }
    }
}
