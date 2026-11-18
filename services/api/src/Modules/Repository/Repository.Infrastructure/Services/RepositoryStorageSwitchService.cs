using System.Text.Json;
using Hangfire;
using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Jobs;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Switches the storage of a folder that already has files (EZOFIS, GCP, OneDrive, Google Drive), in the background.
///
/// Two modes, chosen by the user after a preview (file count, size, estimated time):
///   move    : the folder switches at once, so files uploaded while the move runs go straight to the new storage.
///             Every existing file (all versions, and drafts) is then copied to the new storage at the same path and
///             re-pointed there one by one. Each file opens from the storage on its own row, so files not moved yet
///             keep opening from the old storage. A second pass picks up anything still uploading to the old storage
///             when the folder switched. Old copies stay where they were. Files that fail stay on the old storage
///             (still readable) and are listed; starting the move again retries them.
///   replace : the folder switches at once; the job then deletes the old files from the old storage and removes them
///             from the folder (soft delete), drafts included. New files go to the new storage.
///
/// Progress lives in repository."StorageSwitches" (scripts/postgres/AddRepositoryStorageSwitches.sql), so folder
/// settings can show it and a restarted job continues where it stopped: each pass works on the files that are not
/// on the target storage yet.
/// </summary>
public sealed class RepositoryStorageSwitchService : IRepositoryStorageSwitchService
{
    /// <summary>Files moved or deleted at the same time; stays within Microsoft's and Google's rate limits.</summary>
    private const int Parallelism = 4;
    private const int MaxFailuresKept = 200;
    private static readonly TimeSpan ProgressInterval = TimeSpan.FromSeconds(1.5);
    private static readonly TimeSpan EnqueueTimeout = TimeSpan.FromSeconds(15);

    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IStaticRepositoryProvisioner _provisioner;
    private readonly IRepositoryStorageSeedService _storageSeed;
    private readonly IRepositoryFileStorage _fileStorage;
    private readonly IRepositoryStorageConnectionTester _tester;
    private readonly ITenantDisplayResolver _tenantDisplay;
    private readonly ILogger<RepositoryStorageSwitchService> _logger;

    public RepositoryStorageSwitchService(
        ITenantConnectionProvider connectionProvider,
        IStaticRepositoryProvisioner provisioner,
        IRepositoryStorageSeedService storageSeed,
        IRepositoryFileStorage fileStorage,
        IRepositoryStorageConnectionTester tester,
        ITenantDisplayResolver tenantDisplay,
        ILogger<RepositoryStorageSwitchService> logger)
    {
        _connectionProvider = connectionProvider;
        _provisioner = provisioner;
        _storageSeed = storageSeed;
        _fileStorage = fileStorage;
        _tester = tester;
        _tenantDisplay = tenantDisplay;
        _logger = logger;
    }

    /// <summary>About 3 s per file with 4 at a time, plus the bytes at about 20 MB/s (measured on dev).</summary>
    internal static int EstimateSeconds(int files, long bytes) =>
        (int)Math.Ceiling(files * 3.0 / Parallelism + bytes / (20.0 * 1024 * 1024));

    public async Task<StorageSwitchPreview?> PreviewAsync(
        Guid repositoryId, Guid tenantId, StorageSwitchTarget target, Guid? userId, CancellationToken cancellationToken = default)
    {
        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo == null)
            return null;

        var targetId = await ResolveTargetAsync(tenantId, repo, target.StorageProviderId, target.StorageProviderCode, target.StorageConnectorId, userId, cancellationToken);
        var codes = await ProviderCodesAsync(tenantId, cancellationToken);

        await using var connection = await OpenAsync(cancellationToken);
        var (files, bytes) = await CountOffTargetAsync(connection, repo.ItemsTableName, tenantId, targetId, cancellationToken);
        var drafts = (await CountOffTargetDraftsAsync(connection, repo.StageTableName, tenantId, targetId, cancellationToken)).Count;
        var latest = await TryLoadLatestAsync(connection, tenantId, repositoryId, codes, cancellationToken);

        return new StorageSwitchPreview(
            repositoryId,
            CodeOf(codes, repo.StorageProviderId),
            CodeOf(codes, targetId),
            NothingToDo: targetId == repo.StorageProviderId && files == 0 && drafts == 0,
            files,
            drafts,
            bytes,
            EstimateSeconds(files + drafts, bytes),
            latest is { Status: "Queued" or "Running" } ? latest : null);
    }

    public async Task<StorageSwitchStatus?> StartAsync(
        Guid repositoryId, Guid tenantId, StartStorageSwitchRequest request, Guid? userId, CancellationToken cancellationToken = default)
    {
        var mode = (request.Mode ?? string.Empty).Trim().ToLowerInvariant();
        if (mode is not (StorageSwitchModes.Move or StorageSwitchModes.Replace))
            throw new ArgumentException("mode must be \"move\" or \"replace\".");

        var repo = await _provisioner.GetRepositoryAsync(repositoryId, tenantId, cancellationToken);
        if (repo == null)
            return null;

        var targetId = await ResolveTargetAsync(tenantId, repo, request.StorageProviderId, request.StorageProviderCode, request.StorageConnectorId, userId, cancellationToken);
        var codes = await ProviderCodesAsync(tenantId, cancellationToken);
        var targetCode = CodeOf(codes, targetId);
        if (!_fileStorage.CanRead(StorageRef.From(targetCode, targetId)))
            throw new InvalidOperationException($"Storage provider '{targetCode}' is not available yet.");

        // Prove the new storage takes files before anything changes (a small file is written, read back and removed).
        if (request.StorageConnectorId is Guid connectorId && connectorId != Guid.Empty && !StorageRef.From(targetCode).IsEzofis)
        {
            var check = await _tester.TestAsync(tenantId, targetCode, connectorId, cancellationToken);
            if (!check.Succeeded)
                throw new InvalidOperationException($"EZOFIS could not save a test file to {StorageProviderNames.Display(targetCode)}: {check.Error}");
        }

        await using var connection = await OpenAsync(cancellationToken);
        var latest = await TryLoadLatestAsync(connection, tenantId, repositoryId, codes, cancellationToken);
        if (latest is { Status: "Queued" or "Running" })
            throw new InvalidOperationException("This folder is already switching storage. Wait for it to finish.");

        var (files, bytes) = await CountOffTargetAsync(connection, repo.ItemsTableName, tenantId, targetId, cancellationToken);
        var drafts = await CountOffTargetDraftsAsync(connection, repo.StageTableName, tenantId, targetId, cancellationToken);

        if (targetId == repo.StorageProviderId && files == 0 && drafts.Count == 0)
            throw new InvalidOperationException("The folder already uses this storage and all its files are there.");

        if (mode == StorageSwitchModes.Replace && request.ConfirmDeleteCount != files + drafts.Count)
            throw new InvalidOperationException(
                $"Confirm deleting {files + drafts.Count} files before switching. The number of files has changed since you checked; review it again.");

        var switchId = Guid.NewGuid();
        await InsertAsync(connection, new SwitchRow(
            switchId, tenantId, repositoryId, mode, "Queued", repo.StorageProviderId, targetId,
            files + drafts.Count, bytes + drafts.Bytes, userId), cancellationToken);

        // Both modes: the folder uses the new storage from now on, so new uploads go there. Move copies the existing
        // files in the background (each keeps opening from its old storage until it is copied); replace only cleans
        // up the old files.
        await SetFolderStorageAsync(connection, tenantId, repositoryId, targetId, userId, cancellationToken);

        try
        {
            var tenantDisplay = await _tenantDisplay.ResolveAsync(tenantId, cancellationToken);
            var args = new StorageSwitchJobArgs(tenantId, repositoryId, switchId, userId);
            // Enqueue writes to Hangfire's Postgres storage and can hang when it is stuck: fail fast instead.
            var jobId = await Task.Run(
                    () => BackgroundJob.Enqueue<StorageSwitchJob>(job => job.Execute(tenantDisplay, args, null)),
                    cancellationToken)
                .WaitAsync(EnqueueTimeout, cancellationToken);
            await SetJobIdAsync(connection, switchId, jobId, cancellationToken);
            _logger.LogInformation(
                "Storage switch {SwitchId} ({Mode}) queued for repository {RepositoryId}: {Files} files to {Target}, job {JobId}",
                switchId, mode, repositoryId, files + drafts.Count, targetCode, jobId);
        }
        catch (Exception ex) when (ex is TimeoutException or InvalidOperationException)
        {
            await FinishAsync(connection, switchId, "Failed", "Background jobs are not available right now: " + ex.Message, cancellationToken);
            // Nothing was copied: a move leaves the folder on its old storage, as if it had not been started.
            if (mode == StorageSwitchModes.Move)
                await SetFolderStorageAsync(connection, tenantId, repositoryId, repo.StorageProviderId, userId, cancellationToken);
            throw new InvalidOperationException("Background jobs are not available right now. Try again in a few minutes.", ex);
        }

        return await TryLoadLatestAsync(connection, tenantId, repositoryId, codes, cancellationToken);
    }

    public async Task<StorageSwitchStatus?> GetLatestAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        var codes = await ProviderCodesAsync(tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        return await TryLoadLatestAsync(connection, tenantId, repositoryId, codes, cancellationToken);
    }

    public async Task RunAsync(Guid switchId, Guid tenantId, Guid? userId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var row = await LoadAsync(connection, switchId, cancellationToken)
            ?? throw new InvalidOperationException($"Storage switch {switchId:D} not found.");
        if (row.Status is "Completed" or "CompletedWithErrors" or "Failed")
            return;

        var repo = await _provisioner.GetRepositoryAsync(row.RepositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        var codes = await ProviderCodesAsync(tenantId, cancellationToken);
        var target = StorageRef.From(CodeOf(codes, row.ToStorageProviderId), row.ToStorageProviderId);

        await MarkRunningAsync(connection, switchId, cancellationToken);
        var progress = new Progress(row.DoneFiles, row.FailedFiles, row.DoneBytes, row.Failures);

        try
        {
            if (row.Mode == StorageSwitchModes.Move)
            {
                // The folder already switched when the move started (StartAsync); setting it again is a no-op, and
                // covers a switch queued before that change was deployed.
                await SetFolderStorageAsync(connection, tenantId, row.RepositoryId, row.ToStorageProviderId, userId, cancellationToken);
                await MovePassAsync(repo, tenantId, target, codes, switchId, progress, userId, cancellationToken);
                // Second pass: uploads that were already on their way to the old storage when the folder switched.
                await MovePassAsync(repo, tenantId, target, codes, switchId, progress, userId, cancellationToken);
            }
            else
            {
                await DeletePassAsync(repo, tenantId, target, codes, switchId, progress, userId, cancellationToken);
            }

            await WriteProgressAsync(connection, switchId, progress, cancellationToken);
            await FinishAsync(connection, switchId, progress.Failed > 0 ? "CompletedWithErrors" : "Completed", null, cancellationToken);
            _logger.LogInformation(
                "Storage switch {SwitchId} finished: {Done} done, {Failed} failed", switchId, progress.Done, progress.Failed);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Storage switch {SwitchId} stopped", switchId);
            await WriteProgressAsync(connection, switchId, progress, CancellationToken.None);
            await FinishAsync(connection, switchId, "Failed", ex.Message, CancellationToken.None);
            throw;
        }
    }

    // ---- passes -------------------------------------------------------------------------------------------------

    private async Task MovePassAsync(
        RepositoryDetailDto repo, Guid tenantId, StorageRef target, IReadOnlyDictionary<Guid, string> codes,
        Guid switchId, Progress progress, Guid? userId, CancellationToken cancellationToken)
    {
        var work = new List<FileRow>();
        await using (var connection = await OpenAsync(cancellationToken))
        {
            work.AddRange(await ListOffTargetAsync(connection, repo.ItemsTableName, tenantId, target.BindingId!.Value, drafts: false, cancellationToken));
            work.AddRange(await ListOffTargetAsync(connection, repo.StageTableName, tenantId, target.BindingId!.Value, drafts: true, cancellationToken));
        }

        await Parallel.ForEachAsync(work, new ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = cancellationToken }, async (file, ct) =>
        {
            try
            {
                var source = StorageRef.From(CodeOf(codes, file.StorageProviderId), file.StorageProviderId);
                await using (var stream = await _fileStorage.OpenReadAsync(tenantId, file.FilePath, source, ct))
                {
                    await _fileStorage.SaveAsync(
                        tenantId, repo.Id, file.Id, file.FileName, stream, target, file.FilePath, ct);
                }

                await using var connection = await OpenAsync(ct);
                await RepointAsync(connection, file.Table, tenantId, file.Id, file.StorageProviderId, target.BindingId!.Value, userId, ct);
                progress.Succeeded(file.FileSize);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Storage switch {SwitchId}: could not move {Path}", switchId, file.FilePath);
                progress.FailedOne(file, ex is FileNotFoundException ? "The file is missing in the old storage." : ex.Message);
            }

            await MaybeWriteProgressAsync(switchId, progress, ct);
        });
    }

    private async Task DeletePassAsync(
        RepositoryDetailDto repo, Guid tenantId, StorageRef target, IReadOnlyDictionary<Guid, string> codes,
        Guid switchId, Progress progress, Guid? userId, CancellationToken cancellationToken)
    {
        var work = new List<FileRow>();
        await using (var connection = await OpenAsync(cancellationToken))
        {
            // Files already in the recycle bin go too: their rows are deleted, only the old copies are removed.
            work.AddRange(await ListOffTargetAsync(connection, repo.ItemsTableName, tenantId, target.BindingId!.Value, drafts: false, cancellationToken, includeDeleted: true));
            work.AddRange(await ListOffTargetAsync(connection, repo.StageTableName, tenantId, target.BindingId!.Value, drafts: true, cancellationToken));
        }

        await Parallel.ForEachAsync(work, new ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = cancellationToken }, async (file, ct) =>
        {
            try
            {
                var source = StorageRef.From(CodeOf(codes, file.StorageProviderId), file.StorageProviderId);
                try
                {
                    await _fileStorage.DeleteAsync(tenantId, file.FilePath, source, ct);
                }
                catch (FileNotFoundException)
                {
                    // Already gone: nothing to delete.
                }

                await using var connection = await OpenAsync(ct);
                await SoftDeleteAsync(connection, file.Table, tenantId, file.Id, userId, ct);
                if (!file.WasDeleted)
                    progress.Succeeded(file.FileSize);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Storage switch {SwitchId}: could not delete {Path}", switchId, file.FilePath);
                if (!file.WasDeleted)
                    progress.FailedOne(file, ex.Message);
            }

            await MaybeWriteProgressAsync(switchId, progress, ct);
        });
    }

    // ---- helpers ------------------------------------------------------------------------------------------------

    private async Task<Guid> ResolveTargetAsync(
        Guid tenantId, RepositoryDetailDto repo, Guid? storageProviderId, string? code, Guid? connectorId, Guid? userId, CancellationToken cancellationToken)
    {
        if (storageProviderId is null && string.IsNullOrWhiteSpace(code) && connectorId is null)
            throw new ArgumentException("Choose the storage to switch to (storageProviderCode and storageConnectorId).");
        return await _storageSeed.ResolveStorageBindingAsync(
            tenantId, storageProviderId ?? repo.StorageProviderId, code, connectorId, userId, cancellationToken);
    }

    private async Task<IReadOnlyDictionary<Guid, string>> ProviderCodesAsync(Guid tenantId, CancellationToken cancellationToken) =>
        (await _storageSeed.ListProvidersAsync(tenantId, cancellationToken)).ToDictionary(p => p.Id, p => StorageRef.NormalizeCode(p.Code));

    private static string CodeOf(IReadOnlyDictionary<Guid, string> codes, Guid id) =>
        codes.TryGetValue(id, out var code) ? code : StorageRef.EzofisCode;

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        return connection;
    }

    private static string Table(string name)
    {
        if (!IsValidTable(name))
            throw new InvalidOperationException($"Invalid table name '{name}'.");
        return RepositorySqlHelper.QualifiedItemsTable(name);
    }

    private static bool IsValidTable(string name) =>
        RepositorySqlHelper.IsValidItemsTableName(name) || RepositorySqlHelper.IsValidStageTableName(name);

    /// <summary>Non-deleted files (every version) not on the target storage, and their total size.</summary>
    private static async Task<(int Count, long Bytes)> CountOffTargetAsync(
        NpgsqlConnection connection, string itemsTable, Guid tenantId, Guid targetId, CancellationToken cancellationToken)
    {
        var sql = $"""
            SELECT COUNT(*), COALESCE(SUM(COALESCE(file_size, 0)), 0)
            FROM {Table(itemsTable)}
            WHERE tenant_id = @TenantId AND is_deleted = false
              AND storage_provider_id IS DISTINCT FROM @Target
              AND COALESCE(file_path, '') <> '';
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Target", targetId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        await reader.ReadAsync(cancellationToken);
        return ((int)Math.Min(reader.GetInt64(0), int.MaxValue), Convert.ToInt64(reader.GetValue(1)));
    }

    /// <summary>Drafts (not exported, not deleted) not on the target storage.</summary>
    private static async Task<(int Count, long Bytes)> CountOffTargetDraftsAsync(
        NpgsqlConnection connection, string stageTable, Guid tenantId, Guid targetId, CancellationToken cancellationToken)
    {
        if (!await TableExistsAsync(connection, stageTable, cancellationToken))
            return (0, 0);
        var sql = $"""
            SELECT COUNT(*), COALESCE(SUM(COALESCE(file_size, 0)), 0)
            FROM {Table(stageTable)}
            WHERE tenant_id = @TenantId AND is_deleted = false AND promoted_item_id IS NULL
              AND storage_provider_id IS DISTINCT FROM @Target
              AND COALESCE(file_path, '') <> '';
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Target", targetId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        await reader.ReadAsync(cancellationToken);
        return ((int)Math.Min(reader.GetInt64(0), int.MaxValue), Convert.ToInt64(reader.GetValue(1)));
    }

    private static async Task<IReadOnlyList<FileRow>> ListOffTargetAsync(
        NpgsqlConnection connection, string table, Guid tenantId, Guid targetId, bool drafts,
        CancellationToken cancellationToken, bool includeDeleted = false)
    {
        if (!await TableExistsAsync(connection, table, cancellationToken))
            return [];
        var filter = drafts
            ? "is_deleted = false AND promoted_item_id IS NULL"
            : includeDeleted ? "TRUE" : "is_deleted = false";
        var sql = $"""
            SELECT id, file_path, COALESCE(file_name, ''), COALESCE(file_size, 0), storage_provider_id, is_deleted
            FROM {Table(table)}
            WHERE tenant_id = @TenantId AND {filter}
              AND storage_provider_id IS NOT NULL
              AND storage_provider_id <> @Target
              AND COALESCE(file_path, '') <> ''
            ORDER BY id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Target", targetId);
        var rows = new List<FileRow>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var path = reader.GetString(1);
            var name = reader.GetString(2);
            rows.Add(new FileRow(
                table,
                reader.GetGuid(0),
                path,
                string.IsNullOrWhiteSpace(name) ? Path.GetFileName(path) : name,
                Convert.ToInt64(reader.GetValue(3)),
                reader.GetGuid(4),
                reader.GetBoolean(5)));
        }
        return rows;
    }

    private static async Task<bool> TableExistsAsync(NpgsqlConnection connection, string table, CancellationToken cancellationToken)
    {
        if (!IsValidTable(table))
            return false;
        const string sql = "SELECT 1 FROM information_schema.tables WHERE table_schema = 'repository' AND table_name = @Name;";
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Name", table.ToLowerInvariant());
        return await cmd.ExecuteScalarAsync(cancellationToken) is not null;
    }

    private static async Task RepointAsync(
        NpgsqlConnection connection, string table, Guid tenantId, Guid id, Guid fromId, Guid toId, Guid? userId, CancellationToken cancellationToken)
    {
        var sql = $"""
            UPDATE {Table(table)}
            SET storage_provider_id = @To, modified_at_utc = now(), modified_by = COALESCE(@User, modified_by)
            WHERE id = @Id AND tenant_id = @TenantId AND storage_provider_id = @From;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@To", toId);
        cmd.Parameters.AddWithValue("@From", fromId);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@User", (object?)userId ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task SoftDeleteAsync(
        NpgsqlConnection connection, string table, Guid tenantId, Guid id, Guid? userId, CancellationToken cancellationToken)
    {
        var sql = $"""
            UPDATE {Table(table)}
            SET is_deleted = true, modified_at_utc = now(), modified_by = COALESCE(@User, modified_by)
            WHERE id = @Id AND tenant_id = @TenantId AND is_deleted = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@User", (object?)userId ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task SetFolderStorageAsync(
        NpgsqlConnection connection, Guid tenantId, Guid repositoryId, Guid storageProviderId, Guid? userId, CancellationToken cancellationToken)
    {
        const string sql = """
            UPDATE repository."Repositories"
            SET "StorageProviderId" = @Storage, "ModifiedAtUtc" = now(), "ModifiedBy" = COALESCE(@User, "ModifiedBy")
            WHERE "Id" = @Id AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Storage", storageProviderId);
        cmd.Parameters.AddWithValue("@Id", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@User", (object?)userId ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    // ---- StorageSwitches table -----------------------------------------------------------------------------------

    private sealed record SwitchRow(
        Guid Id, Guid TenantId, Guid RepositoryId, string Mode, string Status, Guid? FromId, Guid ToId,
        int TotalFiles, long TotalBytes, Guid? CreatedBy);

    private sealed record LoadedSwitch(
        Guid RepositoryId, string Mode, string Status, Guid ToStorageProviderId, int DoneFiles, int FailedFiles, long DoneBytes,
        List<StorageSwitchFailure> Failures);

    private static async Task InsertAsync(NpgsqlConnection connection, SwitchRow row, CancellationToken cancellationToken)
    {
        const string sql = """
            INSERT INTO repository."StorageSwitches"
                ("Id", "TenantId", "RepositoryId", "Mode", "Status", "FromStorageProviderId", "ToStorageProviderId",
                 "TotalFiles", "TotalBytes", "CreatedBy")
            VALUES (@Id, @TenantId, @RepositoryId, @Mode, @Status, @From, @To, @TotalFiles, @TotalBytes, @CreatedBy);
            """;
        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@Id", row.Id);
            cmd.Parameters.AddWithValue("@TenantId", row.TenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", row.RepositoryId);
            cmd.Parameters.AddWithValue("@Mode", row.Mode);
            cmd.Parameters.AddWithValue("@Status", row.Status);
            cmd.Parameters.AddWithValue("@From", (object?)row.FromId ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@To", row.ToId);
            cmd.Parameters.AddWithValue("@TotalFiles", row.TotalFiles);
            cmd.Parameters.AddWithValue("@TotalBytes", row.TotalBytes);
            cmd.Parameters.AddWithValue("@CreatedBy", (object?)row.CreatedBy ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            throw new InvalidOperationException(
                "Storage switching is not set up on this tenant database yet: run scripts/postgres/AddRepositoryStorageSwitches.sql.", ex);
        }
    }

    private static async Task SetJobIdAsync(NpgsqlConnection connection, Guid switchId, string jobId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""UPDATE repository."StorageSwitches" SET "JobId" = @JobId WHERE "Id" = @Id;""", connection);
        cmd.Parameters.AddWithValue("@JobId", jobId);
        cmd.Parameters.AddWithValue("@Id", switchId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task MarkRunningAsync(NpgsqlConnection connection, Guid switchId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            """UPDATE repository."StorageSwitches" SET "Status" = 'Running', "StartedAtUtc" = COALESCE("StartedAtUtc", now()) WHERE "Id" = @Id;""",
            connection);
        cmd.Parameters.AddWithValue("@Id", switchId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task FinishAsync(NpgsqlConnection connection, Guid switchId, string status, string? error, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE repository."StorageSwitches"
            SET "Status" = @Status, "LastError" = COALESCE(@Error, "LastError"), "CompletedAtUtc" = now()
            WHERE "Id" = @Id;
            """,
            connection);
        cmd.Parameters.AddWithValue("@Status", status);
        cmd.Parameters.AddWithValue("@Error", (object?)error ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@Id", switchId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private async Task MaybeWriteProgressAsync(Guid switchId, Progress progress, CancellationToken cancellationToken)
    {
        if (!progress.TryTakeWriteTurn(ProgressInterval))
            return;
        try
        {
            await using var connection = await OpenAsync(cancellationToken);
            await WriteProgressAsync(connection, switchId, progress, cancellationToken);
        }
        finally
        {
            progress.ReleaseWriteTurn();
        }
    }

    private static async Task WriteProgressAsync(NpgsqlConnection connection, Guid switchId, Progress progress, CancellationToken cancellationToken)
    {
        var (done, failed, bytes, failures) = progress.Snapshot();
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE repository."StorageSwitches"
            SET "DoneFiles" = @Done, "FailedFiles" = @Failed, "DoneBytes" = @Bytes, "Failures" = @Failures
            WHERE "Id" = @Id;
            """,
            connection);
        cmd.Parameters.AddWithValue("@Done", done);
        cmd.Parameters.AddWithValue("@Failed", failed);
        cmd.Parameters.AddWithValue("@Bytes", bytes);
        cmd.Parameters.Add(new NpgsqlParameter("@Failures", NpgsqlDbType.Jsonb) { Value = JsonSerializer.Serialize(failures, JsonOptions) });
        cmd.Parameters.AddWithValue("@Id", switchId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private static async Task<LoadedSwitch?> LoadAsync(NpgsqlConnection connection, Guid switchId, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "RepositoryId", "Mode", "Status", "ToStorageProviderId", "DoneFiles", "FailedFiles", "DoneBytes", "Failures"::text
            FROM repository."StorageSwitches" WHERE "Id" = @Id;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", switchId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        return new LoadedSwitch(
            reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetGuid(3),
            reader.GetInt32(4), reader.GetInt32(5), reader.GetInt64(6), ParseFailures(reader.GetString(7)));
    }

    private static async Task<StorageSwitchStatus?> TryLoadLatestAsync(
        NpgsqlConnection connection, Guid tenantId, Guid repositoryId, IReadOnlyDictionary<Guid, string> codes, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT "Id", "Mode", "Status", "FromStorageProviderId", "ToStorageProviderId", "TotalFiles", "DoneFiles", "FailedFiles",
                   "TotalBytes", "DoneBytes", "LastError", "CreatedAtUtc", "StartedAtUtc", "CompletedAtUtc", "Failures"::text
            FROM repository."StorageSwitches"
            WHERE "TenantId" = @TenantId AND "RepositoryId" = @RepositoryId
            ORDER BY "CreatedAtUtc" DESC
            LIMIT 1;
            """;
        try
        {
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
                return null;
            return new StorageSwitchStatus(
                reader.GetGuid(0),
                repositoryId,
                reader.GetString(1),
                reader.GetString(2),
                reader.IsDBNull(3) ? null : CodeOf(codes, reader.GetGuid(3)),
                CodeOf(codes, reader.GetGuid(4)),
                reader.GetInt32(5),
                reader.GetInt32(6),
                reader.GetInt32(7),
                reader.GetInt64(8),
                reader.GetInt64(9),
                reader.IsDBNull(10) ? null : reader.GetString(10),
                reader.GetDateTime(11),
                reader.IsDBNull(12) ? null : reader.GetDateTime(12),
                reader.IsDBNull(13) ? null : reader.GetDateTime(13),
                ParseFailures(reader.GetString(14)));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedTable)
        {
            // Script not run yet on this tenant: no switch has ever happened.
            return null;
        }
    }

    private static List<StorageSwitchFailure> ParseFailures(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<List<StorageSwitchFailure>>(json, JsonOptions) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private sealed record FileRow(string Table, Guid Id, string FilePath, string FileName, long FileSize, Guid StorageProviderId, bool WasDeleted);

    /// <summary>Counters shared by the parallel workers; one of them writes them to the table at a time.</summary>
    private sealed class Progress
    {
        private readonly object _gate = new();
        private readonly List<StorageSwitchFailure> _failures;
        private int _done;
        private int _failed;
        private long _bytes;
        private int _writing;
        private DateTime _lastWrite = DateTime.MinValue;

        public Progress(int done, int failed, long bytes, List<StorageSwitchFailure> failures)
        {
            _done = done;
            _failed = failed;
            _bytes = bytes;
            _failures = failures;
        }

        public int Done { get { lock (_gate) return _done; } }
        public int Failed { get { lock (_gate) return _failed; } }

        public void Succeeded(long bytes)
        {
            lock (_gate)
            {
                _done++;
                _bytes += bytes;
                // A retried file that succeeds now is no longer a failure.
            }
        }

        public void FailedOne(FileRow file, string error)
        {
            lock (_gate)
            {
                _failed++;
                _failures.RemoveAll(f => f.ItemId == file.Id);
                if (_failures.Count < MaxFailuresKept)
                    _failures.Add(new StorageSwitchFailure(file.Id, file.FileName, error.Length > 300 ? error[..300] : error));
            }
        }

        public (int Done, int Failed, long Bytes, List<StorageSwitchFailure> Failures) Snapshot()
        {
            lock (_gate)
                return (_done, _failed, _bytes, [.. _failures]);
        }

        public bool TryTakeWriteTurn(TimeSpan interval)
        {
            lock (_gate)
            {
                if (DateTime.UtcNow - _lastWrite < interval)
                    return false;
            }
            if (Interlocked.CompareExchange(ref _writing, 1, 0) != 0)
                return false;
            lock (_gate)
                _lastWrite = DateTime.UtcNow;
            return true;
        }

        public void ReleaseWriteTurn() => Interlocked.Exchange(ref _writing, 0);
    }
}
