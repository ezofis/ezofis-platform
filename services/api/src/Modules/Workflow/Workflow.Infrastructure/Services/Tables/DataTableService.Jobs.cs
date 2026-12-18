using System.Xml;
using Npgsql;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>Imports and syncs as jobs: one at a time per table, with their progress in workflow.data_table_jobs.</summary>
public sealed partial class DataTableService
{
    /// <summary>How long a request waits for its import or sync before answering that it goes on.</summary>
    private static readonly TimeSpan JobWait = TimeSpan.FromSeconds(8);

    /// <summary>How long opening a table waits for a sync that is due before showing the rows it has.</summary>
    private static readonly TimeSpan DueSyncWait = TimeSpan.FromSeconds(3);

    /// <summary>A running job reports in every <see cref="HeartbeatEvery"/>; one not heard of for this long has stopped with its server.</summary>
    private const string StaleAfter = "2 minutes";
    private static readonly TimeSpan HeartbeatEvery = TimeSpan.FromSeconds(3);

    private sealed class TableJob(Guid tableId)
    {
        public Guid TableId { get; } = tableId;
        public Guid JobId { get; } = Guid.NewGuid();
        public volatile int Rows;
        public volatile int Skipped;

        /// <summary>Who started it and how, kept for the table's change log when it finishes.</summary>
        public string Kind { get; set; } = "";
        public Guid UserId { get; set; }
        public string? Via { get; set; }
        public bool Replace { get; set; }
    }

    public async Task<DataTableJobDto?> GetJobAsync(
        Guid tenantId, DataTableCaller caller, Guid id, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        var table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        if (!table.Permissions.CanView)
            throw new DataTableForbiddenException("You don't have access to this table.");

        await using var cmd = new NpgsqlCommand(
            $"""
            SELECT kind, status, rows_done, rows_skipped, error, started_at_utc,
                   status = 'RUNNING' AND updated_at_utc < now() - interval '{StaleAfter}'
            FROM workflow.data_table_jobs WHERE table_id = @TableId;
            """, connection);
        cmd.Parameters.AddWithValue("@TableId", id);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return null;
        var stopped = reader.GetBoolean(6);
        return new DataTableJobDto(
            reader.GetString(0),
            stopped ? "FAILED" : reader.GetString(1),
            reader.GetInt32(2),
            reader.GetInt32(3),
            stopped
                ? "It was interrupted before it finished, so nothing was changed. Please try again."
                : reader.IsDBNull(4) ? null : reader.GetString(4),
            reader.GetDateTime(5));
    }

    /// <summary>
    /// Starts an import or sync and waits up to <paramref name="wait"/> for it (a failure in that time is thrown).
    /// Returns the job and whether it is still going, or null when the table already has one running.
    /// </summary>
    private async Task<(TableJob Job, bool Running)?> RunJobAsync(
        Guid tenantId, Guid tableId, Guid userId, string kind, TimeSpan wait,
        Func<DataTableService, TableJob, NpgsqlConnection, Task> work, CancellationToken cancellationToken)
    {
        var job = new TableJob(tableId) { Kind = kind, UserId = userId, Via = ViaText };
        await using (var connection = await OpenAsync(cancellationToken))
        {
            await using var cmd = new NpgsqlCommand(
                $"""
                INSERT INTO workflow.data_table_jobs (table_id, job_id, kind, status, started_by)
                VALUES (@TableId, @JobId, @Kind, 'RUNNING', @UserId)
                ON CONFLICT (table_id) DO UPDATE
                SET job_id = EXCLUDED.job_id, kind = EXCLUDED.kind, status = EXCLUDED.status, started_by = EXCLUDED.started_by,
                    rows_done = 0, rows_skipped = 0, error = NULL, started_at_utc = now(), updated_at_utc = now()
                WHERE data_table_jobs.status <> 'RUNNING' OR data_table_jobs.updated_at_utc < now() - interval '{StaleAfter}';
                """, connection);
            cmd.Parameters.AddWithValue("@TableId", tableId);
            cmd.Parameters.AddWithValue("@JobId", job.JobId);
            cmd.Parameters.AddWithValue("@Kind", kind);
            cmd.Parameters.AddWithValue("@UserId", userId);
            if (await cmd.ExecuteNonQueryAsync(cancellationToken) == 0)
                return null;
        }

        var task = _jobs.Start(tenantId, _tenantContext.ConnectionString!, userId, service => service.WorkAsync(job, work));
        if (await Task.WhenAny(task, Task.Delay(wait, CancellationToken.None)) != task)
            return (job, true);
        await task;
        return (job, false);
    }

    private async Task WorkAsync(TableJob job, Func<DataTableService, TableJob, NpgsqlConnection, Task> work)
    {
        using var stop = new CancellationTokenSource();
        var heartbeat = HeartbeatAsync(job, stop.Token);
        string? error = null;
        try
        {
            await _jobs.Slots.WaitAsync();
            try
            {
                await using var connection = await OpenAsync(CancellationToken.None);
                await work(this, job, connection);
                await RefreshOpenRequestsAsync(connection, job.TableId);
            }
            finally
            {
                _jobs.Slots.Release();
            }
        }
        catch (Exception ex)
        {
            error = ex is ArgumentException or InvalidOperationException or NotSupportedException or HttpRequestException
                ? ex.Message
                : "Something went wrong, so nothing was changed. Please try again.";
            throw;
        }
        finally
        {
            await stop.CancelAsync();
            await heartbeat;
            await ReportAsync(job, error is null ? "DONE" : "FAILED", error);
        }
    }

    private async Task HeartbeatAsync(TableJob job, CancellationToken stop)
    {
        using var timer = new PeriodicTimer(HeartbeatEvery);
        try
        {
            while (await timer.WaitForNextTickAsync(stop))
                await ReportAsync(job, "RUNNING", null);
        }
        catch (OperationCanceledException)
        {
            // The job ended.
        }
    }

    private async Task ReportAsync(TableJob job, string status, string? error)
    {
        try
        {
            await using var connection = await OpenAsync(CancellationToken.None);
            await using var cmd = new NpgsqlCommand(
                """
                UPDATE workflow.data_table_jobs
                SET status = @Status, rows_done = @Rows, rows_skipped = @Skipped, error = @Error, updated_at_utc = now()
                WHERE table_id = @TableId AND job_id = @JobId AND status = 'RUNNING';
                """, connection);
            cmd.Parameters.AddWithValue("@TableId", job.TableId);
            cmd.Parameters.AddWithValue("@JobId", job.JobId);
            cmd.Parameters.AddWithValue("@Status", status);
            cmd.Parameters.AddWithValue("@Rows", job.Rows);
            cmd.Parameters.AddWithValue("@Skipped", job.Skipped);
            cmd.Parameters.Add(new NpgsqlParameter("@Error", NpgsqlTypes.NpgsqlDbType.Text)
            {
                Value = (object?)(error is { Length: > 1000 } ? error[..1000] : error) ?? DBNull.Value
            });
            await cmd.ExecuteNonQueryAsync();
        }
        catch (Exception ex) when (ex is NpgsqlException or TimeoutException)
        {
            // Progress is a courtesy: the import itself must not stop over it.
        }
    }

    /// <summary>Marks the job done in the same transaction as its rows, so a server that stops right after can't report a failure.</summary>
    private static async Task FinishInAsync(NpgsqlConnection connection, NpgsqlTransaction tx, TableJob job)
    {
        await using var cmd = new NpgsqlCommand(
            """
            UPDATE workflow.data_table_jobs
            SET status = 'DONE', rows_done = @Rows, rows_skipped = @Skipped, error = NULL, updated_at_utc = now()
            WHERE table_id = @TableId AND job_id = @JobId;
            """, connection, tx);
        cmd.Parameters.AddWithValue("@TableId", job.TableId);
        cmd.Parameters.AddWithValue("@JobId", job.JobId);
        cmd.Parameters.AddWithValue("@Rows", job.Rows);
        cmd.Parameters.AddWithValue("@Skipped", job.Skipped);
        await cmd.ExecuteNonQueryAsync();

        var note = job.Kind == "IMPORT"
            ? (job.Replace ? "Replaced all rows" : "Added rows") + (job.Skipped > 0 ? $"; {job.Skipped} skipped" : "")
            : "Synced from the source" + (job.Skipped > 0 ? $"; {job.Skipped} skipped" : "");
        await LogChangeAsync(connection, tx, job.TableId, null, job.Kind == "IMPORT" ? "import" : "sync", job.UserId, null, null,
            job.Via, null, null, job.Rows, note, CancellationToken.None);
    }

    private static bool IsBadFile(Exception ex) => ex is XmlException or InvalidDataException;
}
