using Hangfire;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.AuditLog;

/// <summary>What the nightly job did on one log database.</summary>
public sealed record AuditLogNightlyResult(string LogDatabase)
{
    public int PartitionsCreated { get; set; }
    public List<string> Archived { get; } = [];
    public List<string> Dropped { get; } = [];
    public List<string> Failed { get; } = [];
    public bool Skipped { get; set; }
}

/// <summary>
/// Audit &amp; Logs nightly job (Hangfire, 02:00 UTC by default), for every customer's log database, with the owner role:
/// <list type="number">
/// <item>Keep the next 3 months of partitions ready (<c>audit.ensure_partitions</c>).</item>
/// <item>For each month past its live period (<c>audit.partitions_due</c>): when it must be archived (App), write it to
/// Parquet, upload it to the archive container (cool tier, locked for <c>archive_years</c>), read it back, and record it in
/// <c>audit.archive_manifest</c>, verified only when the row count and checksum match. Then drop it
/// (<c>audit.drop_partition</c> refuses an App month that is not archived and verified). Sandbox months are just dropped.</item>
/// <item>Roll hourly totals older than 90 days into daily totals (<c>audit.rollup_totals</c>).</item>
/// </list>
/// A failure on one month or one customer never stops the others. Nothing is dropped while the archive store is not
/// configured, except months that need no archive.
/// </summary>
public sealed class AuditLogNightlyJob(
    IDbContextFactory<CatalogDbContext> catalog,
    IAuditLogArchiveStore archive,
    IOptions<AuditLogDatabaseOptions> options,
    ILogger<AuditLogNightlyJob> logger)
{
    public const string JobId = "audit-log-nightly";
    private const long LockKey = 0x4155_4449_5431; // "AUDIT1": one run per log database at a time

    [DisableConcurrentExecution(timeoutInSeconds: 3600)]
    [AutomaticRetry(Attempts = 0)]
    public async Task RunAsync(CancellationToken ct)
    {
        if (!options.Value.Enabled)
            return;

        var targets = await ReadLogDatabasesAsync(ct);
        int archived = 0, dropped = 0, failed = 0;
        foreach (var (name, ownerConnectionString) in targets)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var result = await RunForDatabaseAsync(ownerConnectionString, name, ct);
                archived += result.Archived.Count;
                dropped += result.Dropped.Count;
                failed += result.Failed.Count;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                failed++;
                logger.LogWarning(ex, "Audit log nightly job failed on {LogDatabase}.", name);
            }
        }
        logger.LogInformation("Audit log nightly job: {Databases} log database(s), {Archived} month(s) archived, {Dropped} dropped, {Failed} failed.",
            targets.Count, archived, dropped, failed);
    }

    /// <summary>One log database. <paramref name="ownerConnectionString"/>: an admin login that is a member of <c>ezofis_log_owner</c>.</summary>
    public async Task<AuditLogNightlyResult> RunForDatabaseAsync(string ownerConnectionString, string logDatabase, CancellationToken ct)
    {
        var result = new AuditLogNightlyResult(logDatabase);
        var cs = new NpgsqlConnectionStringBuilder(ownerConnectionString) { Database = logDatabase, Pooling = false, Enlist = false };
        await using var conn = new NpgsqlConnection(cs.ConnectionString);
        await conn.OpenAsync(ct);
        await ExecAsync(conn, $"SET ROLE {LogDatabaseCreator.OwnerRole}", ct);

        await using (var lockCmd = new NpgsqlCommand($"SELECT pg_try_advisory_lock({LockKey})", conn))
        {
            if (await lockCmd.ExecuteScalarAsync(ct) is not true)
            {
                result.Skipped = true;
                logger.LogInformation("Audit log nightly job: {LogDatabase} is already being processed; skipped.", logDatabase);
                return result;
            }
        }

        await using (var ensure = new NpgsqlCommand("SELECT audit.ensure_partitions(3)", conn))
            result.PartitionsCreated = Convert.ToInt32(await ensure.ExecuteScalarAsync(ct));

        foreach (var due in await ReadDueAsync(conn, ct))
        {
            try
            {
                if (due.Archive)
                {
                    if (!archive.IsConfigured)
                    {
                        result.Failed.Add(due.Partition);
                        logger.LogWarning("Audit log nightly job: {Partition} in {LogDatabase} must be archived but blob storage is not configured; kept.",
                            due.Partition, logDatabase);
                        continue;
                    }
                    if (!await EnsureArchivedAsync(conn, logDatabase, due, ct))
                    {
                        result.Failed.Add(due.Partition);
                        continue;
                    }
                    result.Archived.Add(due.Partition);
                }

                if (await DropAsync(conn, due, ct))
                    result.Dropped.Add(due.Partition);
                else
                    result.Failed.Add(due.Partition);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                result.Failed.Add(due.Partition);
                logger.LogWarning(ex, "Audit log nightly job: {Partition} in {LogDatabase} failed; kept for the next run.", due.Partition, logDatabase);
            }
        }

        await ExecAsync(conn, "SELECT audit.rollup_totals()", ct);
        await ExecAsync(conn, $"SELECT pg_advisory_unlock({LockKey})", ct);
        return result;
    }

    /// <summary>Archive file path: <c>&lt;log db&gt;/&lt;table&gt;/&lt;env&gt;/&lt;yyyy-MM&gt;.parquet</c>.</summary>
    public static string ArchivePath(string logDatabase, string table, string environment, DateOnly month) =>
        $"{logDatabase}/{table}/{environment}/{month:yyyy-MM}.parquet";

    private sealed record Due(string Partition, string Table, string Environment, DateOnly PeriodStart, DateOnly PeriodEnd, bool Archive, int? ArchiveYears);

    private static async Task<List<Due>> ReadDueAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            SELECT d.partition_name, d.table_name, d.environment, d.period_start, d.period_end, d.archive, r.archive_years
            FROM audit.partitions_due() d
            JOIN audit.retention r ON r.table_name = d.table_name AND r.environment = d.environment
            ORDER BY d.period_start, d.partition_name
            """, conn);
        var list = new List<Due>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new Due(r.GetString(0), r.GetString(1), r.GetString(2),
                r.GetFieldValue<DateOnly>(3), r.GetFieldValue<DateOnly>(4), r.GetBoolean(5), r.IsDBNull(6) ? null : r.GetInt32(6)));
        return list;
    }

    /// <summary>True when the month is in the archive, read back and verified (now or on an earlier night).</summary>
    private async Task<bool> EnsureArchivedAsync(NpgsqlConnection conn, string logDatabase, Due due, CancellationToken ct)
    {
        var live = await CountAsync(conn, due.Partition, null, ct);

        await using (var m = new NpgsqlCommand(
            "SELECT row_count, blob_path FROM audit.archive_manifest WHERE partition_name = @p AND verified_at IS NOT NULL", conn))
        {
            m.Parameters.AddWithValue("p", due.Partition);
            await using var r = await m.ExecuteReaderAsync(ct);
            if (await r.ReadAsync(ct) && !r.IsDBNull(0) && r.GetInt64(0) == live)
                return true;
        }

        var dir = Path.Combine(Path.GetTempPath(), "ezofis-audit-archive", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var local = Path.Combine(dir, "export.parquet");
            var back = Path.Combine(dir, "readback.parquet");
            var path = ArchivePath(logDatabase, due.Table, due.Environment, due.PeriodStart);

            // A file from an earlier attempt that was not verified: use it if it holds exactly these rows,
            // otherwise write a new file beside it (archive files are never overwritten).
            if (await archive.ExistsAsync(path, ct))
            {
                await archive.DownloadAsync(path, back, ct);
                var existingRows = await ParquetPartitionExporter.CountRowsAsync(back, ct);
                if (existingRows == live)
                {
                    await RecordAsync(conn, due, live, existingRows, await ParquetPartitionExporter.Sha256Async(back, ct), path, verified: true, ct);
                    return true;
                }
                path = path[..^".parquet".Length] + $"-{DateTime.UtcNow:yyyyMMddHHmmss}.parquet";
                File.Delete(back);
            }

            var rows = await ParquetPartitionExporter.ExportAsync(conn, due.Partition, local, ct);
            var sha = await ParquetPartitionExporter.Sha256Async(local, ct);
            DateTimeOffset? lockUntil = due.ArchiveYears is > 0
                ? new DateTimeOffset(due.PeriodEnd.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero).AddYears(due.ArchiveYears.Value)
                : null;
            await archive.UploadAsync(path, local, lockUntil, ct);

            await archive.DownloadAsync(path, back, ct);
            var fileRows = await ParquetPartitionExporter.CountRowsAsync(back, ct);
            var backSha = await ParquetPartitionExporter.Sha256Async(back, ct);
            var verified = fileRows == rows && rows == live && string.Equals(sha, backSha, StringComparison.Ordinal);
            await RecordAsync(conn, due, rows, fileRows, sha, path, verified, ct);
            if (!verified)
                logger.LogWarning("Audit log archive of {Partition} in {LogDatabase} did not verify ({Rows} rows, {FileRows} in the file, {Live} live); kept.",
                    due.Partition, logDatabase, rows, fileRows, live);
            return verified;
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    private static async Task RecordAsync(NpgsqlConnection conn, Due due, long rows, long fileRows, string sha, string path, bool verified,
        CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(
            """
            INSERT INTO audit.archive_manifest
                (partition_name, table_name, environment, period_start, period_end, row_count, file_rows, sha256, blob_path, exported_at, verified_at)
            VALUES (@p, @t, @e, @s, @end, @rows, @fileRows, @sha, @path, now(), CASE WHEN @verified THEN now() END)
            ON CONFLICT (partition_name) DO UPDATE SET
                row_count = EXCLUDED.row_count, file_rows = EXCLUDED.file_rows, sha256 = EXCLUDED.sha256,
                blob_path = EXCLUDED.blob_path, exported_at = EXCLUDED.exported_at, verified_at = EXCLUDED.verified_at
            """, conn);
        cmd.Parameters.AddWithValue("p", due.Partition);
        cmd.Parameters.AddWithValue("t", due.Table);
        cmd.Parameters.AddWithValue("e", due.Environment);
        cmd.Parameters.AddWithValue("s", due.PeriodStart);
        cmd.Parameters.AddWithValue("end", due.PeriodEnd);
        cmd.Parameters.AddWithValue("rows", rows);
        cmd.Parameters.AddWithValue("fileRows", fileRows);
        cmd.Parameters.AddWithValue("sha", sha);
        cmd.Parameters.AddWithValue("path", path);
        cmd.Parameters.AddWithValue("verified", verified);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>
    /// Drops the month. For an archived month, inserts are blocked first and the rows are counted again: if a late row
    /// arrived after the export, the archive is marked unverified and the month is kept (exported again next night).
    /// </summary>
    private async Task<bool> DropAsync(NpgsqlConnection conn, Due due, CancellationToken ct)
    {
        await using var tx = await conn.BeginTransactionAsync(ct);
        if (due.Archive)
        {
            await using (var lockCmd = new NpgsqlCommand($"LOCK TABLE audit.\"{due.Partition}\" IN EXCLUSIVE MODE", conn, tx))
                await lockCmd.ExecuteNonQueryAsync(ct);
            var live = await CountAsync(conn, due.Partition, tx, ct);
            await using var check = new NpgsqlCommand(
                "SELECT row_count FROM audit.archive_manifest WHERE partition_name = @p AND verified_at IS NOT NULL", conn, tx);
            check.Parameters.AddWithValue("p", due.Partition);
            if (await check.ExecuteScalarAsync(ct) is not long archived || archived != live)
            {
                await tx.RollbackAsync(ct);
                await using var reset = new NpgsqlCommand("UPDATE audit.archive_manifest SET verified_at = NULL WHERE partition_name = @p", conn);
                reset.Parameters.AddWithValue("p", due.Partition);
                await reset.ExecuteNonQueryAsync(ct);
                logger.LogWarning("Audit log month {Partition} changed after it was archived; kept and archived again next run.", due.Partition);
                return false;
            }
        }
        await using (var drop = new NpgsqlCommand("SELECT audit.drop_partition(@p)", conn, tx))
        {
            drop.Parameters.AddWithValue("p", due.Partition);
            await drop.ExecuteNonQueryAsync(ct);
        }
        await tx.CommitAsync(ct);
        return true;
    }

    private static async Task<long> CountAsync(NpgsqlConnection conn, string partition, NpgsqlTransaction? tx, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand($"SELECT count(*) FROM audit.\"{partition.Replace("\"", "\"\"")}\"", conn, tx) { CommandTimeout = 0 };
        return (long)(await cmd.ExecuteScalarAsync(ct))!;
    }

    private static async Task ExecAsync(NpgsqlConnection conn, string sql, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand(sql, conn) { CommandTimeout = 0 };
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>
    /// Each log database once, with an owner connection: the admin login of a tenant that uses it (its App or Sandbox)
    /// on the host/port of the log database's stored connection string.
    /// </summary>
    private async Task<List<(string Name, string OwnerConnectionString)>> ReadLogDatabasesAsync(CancellationToken ct)
    {
        var list = new List<(string, string)>();
        await using var db = await catalog.CreateDbContextAsync(ct);
        await using var conn = new NpgsqlConnection(db.Database.GetConnectionString());
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """
            SELECT DISTINCT ON ("LogDatabaseName") "LogDatabaseName", "LogConnectionString", "ConnectionString"
            FROM catalog."Tenants"
            WHERE "LogDatabaseName" IS NOT NULL AND "LogConnectionString" IS NOT NULL
            ORDER BY "LogDatabaseName", "IsActive" DESC, "CreatedAtUtc"
            """, conn);
        try
        {
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var name = r.GetString(0);
                if (!LogDatabaseCreator.NamePattern().IsMatch(name))
                    continue;
                var log = new NpgsqlConnectionStringBuilder(r.GetString(1));
                var owner = new NpgsqlConnectionStringBuilder(r.GetString(2)) { Host = log.Host, Port = log.Port, Database = name };
                list.Add((name, owner.ConnectionString));
            }
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UndefinedColumn)
        {
            logger.LogWarning("catalog.Tenants has no LogDatabaseName column: run scripts/2026-12-14_catalog_audit_log_database.sql.");
        }
        return list;
    }
}
