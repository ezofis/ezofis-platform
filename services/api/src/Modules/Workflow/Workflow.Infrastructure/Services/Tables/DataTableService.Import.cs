using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Imports and syncs: rows are read and written a batch at a time, in one transaction, so a table of any size
/// is filled whole or not at all.
/// </summary>
public sealed partial class DataTableService
{
    /// <summary>Rows written in one statement.</summary>
    private const int WriteBatch = 2000;
    private const int WriteTimeout = 900;

    /// <summary>Syncs as a job; a source that can't be read is told by the table's last sync error.</summary>
    private async Task SyncInBackgroundAsync(Guid tenantId, Guid id, Guid userId, TimeSpan wait, CancellationToken cancellationToken)
    {
        try
        {
            await RunJobAsync(tenantId, id, userId, "SYNC", wait,
                (service, job, own) => service.SyncInternalAsync(own, tenantId, id, userId, CancellationToken.None, job: job),
                cancellationToken);
        }
        catch (ArgumentException)
        {
            // Saved as the last sync error.
        }
    }

    public Task<DataTableImportResultDto?> ImportAsync(
        Guid tenantId, DataTableCaller caller, Guid id, DataTableImportRequestDto request, CancellationToken cancellationToken = default) =>
        ImportCoreAsync(tenantId, caller, id, request.Mapping, request.Mode, () =>
        {
            var source = NormalizeSource(request.Source);
            if (DataTableSourceTypes.IsByHand(source.Type))
                throw new ArgumentException("Choose a connection to import from.");
            return Task.FromResult<Func<DataTableService, Task<SourceRecords>>>(service => service.ReadSourceAsync(source, CancellationToken.None));
        }, cancellationToken);

    public async Task<DataTableImportResultDto?> ImportFileAsync(
        Guid tenantId, DataTableCaller caller, Guid id, Stream content, string fileName, string? sheetName,
        IReadOnlyList<DataTableFieldMapDto> mapping, string? mode, CancellationToken cancellationToken = default)
    {
        Stream? copy = null;
        return await ImportCoreAsync(tenantId, caller, id, mapping, mode, async () =>
        {
            // The import may outlive the request, and the uploaded file does not: keep a copy.
            copy = TabularFileReader.TempFile();
            try
            {
                await content.CopyToAsync(copy, cancellationToken);
                copy.Position = 0;
            }
            catch
            {
                await copy.DisposeAsync();
                throw;
            }

            return _ => ReadFileAsync(copy, fileName, sheetName);
        }, cancellationToken, async table =>
        {
            try
            {
                return LoadLineItems(table, copy!, fileName);
            }
            catch
            {
                await copy!.DisposeAsync();
                throw;
            }
        });
    }

    /// <summary>Line items read from an extra sheet: table column key → (key of the main row → its line rows).</summary>
    internal sealed class LineItems : Dictionary<string, Dictionary<string, List<Dictionary<string, object?>>>>;

    /// <summary>The sheet name Excel allows for a column label: no []:*?/\ and at most 31 characters. The web's template uses the same rule.</summary>
    internal static string SheetNameFor(string label)
    {
        var name = new string(label.Select(c => "[]:*?/\\".Contains(c) ? ' ' : c).ToArray()).Trim();
        return name.Length > 31 ? name[..31].Trim() : name;
    }

    /// <summary>Most line rows kept for one main row, as for a TABLE value read from a source.</summary>
    private const int MaxLineRows = 1000;

    /// <summary>
    /// A TABLE column whose label is also the name of a sheet in an .xlsx file takes its rows from that sheet: the sheet
    /// has the table's Unique column(s) to say which main row a line belongs to, and one column per inner column.
    /// Null when the file has no such sheet. The file is left at its start.
    /// </summary>
    internal static LineItems? LoadLineItems(DataTableDto table, Stream file, string fileName)
    {
        if (!Path.GetExtension(fileName).Equals(".xlsx", StringComparison.OrdinalIgnoreCase))
            return null;
        var wanted = table.Columns.Where(c => c.Type == "TABLE" && c.Columns is { Count: > 0 }).ToList();
        if (wanted.Count == 0)
            return null;

        file.Position = 0;
        var names = TabularFileReader.ListXlsxSheets(file);
        var keys = KeyColumns(table.Columns);
        var result = new LineItems();
        foreach (var column in wanted)
        {
            var wantedName = SheetNameFor(column.Label);
            var sheetName = names.FirstOrDefault(n =>
                string.Equals(n.Trim(), column.Label.Trim(), StringComparison.OrdinalIgnoreCase)
                || string.Equals(n.Trim(), wantedName, StringComparison.OrdinalIgnoreCase));
            if (sheetName is null)
                continue;

            // A sheet left blank (the template's) has nothing to link.
            file.Position = 0;
            if (!TabularFileReader.Open(file, fileName, sheetName).Rows.Any())
                continue;
            if (keys.Count == 0)
                throw new ArgumentException(
                    $"The \"{column.Label}\" sheet is linked to the main sheet by the Unique column, but this table has none. Turn on Unique for a column first.");

            file.Position = 0;
            var sheet = TabularFileReader.Open(file, fileName, sheetName);
            var headers = UniqueNames(sheet.Headers);
            int IndexOf(string label) => headers.FindIndex(h => string.Equals(h.Trim(), label.Trim(), StringComparison.OrdinalIgnoreCase));

            var linkAt = keys.Select(k => IndexOf(k.Label)).ToList();
            var missing = keys.Where((_, i) => linkAt[i] < 0).Select(k => k.Label).ToList();
            if (missing.Count > 0)
                throw new ArgumentException(
                    $"The \"{column.Label}\" sheet needs a \"{string.Join("\", \"", missing)}\" column to link each line to its row on the main sheet.");

            var inner = column.Columns!.Select(c => (Column: c, At: IndexOf(c.Label))).Where(c => c.At >= 0).ToList();
            var groups = new Dictionary<string, List<Dictionary<string, object?>>>(StringComparer.Ordinal);
            foreach (var row in sheet.Rows)
            {
                var parts = linkAt.Select(i => KeyPart(row[i])).ToList();
                if (parts.Any(p => p is null))
                    continue;
                var line = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (var c in column.Columns!)
                    line[c.Key] = null;
                foreach (var (c, at) in inner)
                    line[c.Key] = ToTyped(c.Type, row[at]);
                if (line.Values.All(v => v is null))
                    continue;
                var key = string.Join('\u001f', parts!);
                if (!groups.TryGetValue(key, out var lines))
                    groups[key] = lines = [];
                if (lines.Count < MaxLineRows)
                    lines.Add(line);
            }

            result[column.Key] = groups;
        }

        file.Position = 0;
        return result.Count == 0 ? null : result;
    }

    /// <param name="prepare">Checks the source and keeps what the import needs of it; the job then opens it.</param>
    private async Task<DataTableImportResultDto?> ImportCoreAsync(
        Guid tenantId, DataTableCaller caller, Guid id, IReadOnlyList<DataTableFieldMapDto>? requestMapping, string? requestMode,
        Func<Task<Func<DataTableService, Task<SourceRecords>>>> prepare, CancellationToken cancellationToken,
        Func<DataTableDto, Task<LineItems?>>? loadLineItems = null)
    {
        DataTableDto? table;
        await using (var connection = await OpenAsync(cancellationToken))
            table = await LoadAsync(connection, tenantId, caller, id, cancellationToken);
        if (table is null)
            return null;
        var mode = string.Equals(requestMode, DataTableImportModes.Replace, StringComparison.OrdinalIgnoreCase)
            ? DataTableImportModes.Replace
            : DataTableImportModes.Append;
        if (!table.Permissions.CanAdd)
            throw new DataTableForbiddenException("You don't have permission to add rows to this table.");
        if (mode == DataTableImportModes.Replace && !table.Permissions.CanDelete)
            throw new DataTableForbiddenException("Replacing rows needs delete permission on this table.");

        var mapping = (requestMapping ?? [])
            .Where(m => !string.IsNullOrWhiteSpace(m.SourceField) && table.Columns.Any(c => c.Key == m.ColumnKey))
            .GroupBy(m => m.ColumnKey)
            .ToDictionary(g => g.Key, g => g.First().SourceField.Trim(), StringComparer.Ordinal);
        if (mapping.Count == 0)
            throw new ArgumentException("Map at least one column to a source field.");

        var open = await prepare();
        var lineItems = loadLineItems is null ? null : await loadLineItems(table);
        var run = await RunJobAsync(tenantId, id, caller.UserId, "IMPORT", JobWait,
            async (service, job, own) =>
            {
                job.Replace = mode == DataTableImportModes.Replace;
                await using var data = await open(service);
                try
                {
                    await WriteImportAsync(own, table, mapping, mode == DataTableImportModes.Replace, data, job, caller.UserId, lineItems);
                }
                catch (Exception ex) when (IsBadFile(ex))
                {
                    throw new ArgumentException("The file could not be read to its end, so nothing was imported.", ex);
                }
            },
            cancellationToken);
        return run is { } r
            ? new DataTableImportResultDto(r.Job.Rows, r.Job.Skipped, mode, r.Running)
            : throw new ArgumentException("This table is already loading rows. Wait for it to finish, then try again.");
    }

    private static async Task WriteImportAsync(
        NpgsqlConnection connection, DataTableDto table, IReadOnlyDictionary<string, string> mapping, bool replace,
        SourceRecords data, TableJob job, Guid userId, LineItems? lineItems = null)
    {
        await EnsureStorageAsync(connection, table.Id, CancellationToken.None);
        await using var tx = await BeginWriteAsync(connection, table.Id);
        if (replace)
        {
            await using var del = new NpgsqlCommand(
                "DELETE FROM workflow.data_table_rows WHERE table_id = @TableId;", connection, tx) { CommandTimeout = WriteTimeout };
            del.Parameters.AddWithValue("@TableId", table.Id);
            await del.ExecuteNonQueryAsync();
        }

        var keys = KeyColumns(table.Columns);
        if (keys.Count == 0)
        {
            await WriteRowsAsync(Payloads(), job, (payloads, externalIds) =>
                InsertRowsAsync(connection, tx, table.Id, userId, job.Via, payloads, externalIds));
        }
        else
        {
            // Rows are told apart by their key: a record whose key the table already has updates that row (the last
            // record of a key wins); any other record is added.
            var known = replace ? new Dictionary<string, Guid>() : await LoadKeysAsync(connection, tx, table.Id, keys);
            await WriteRowsAsync(Payloads(), job, (payloads, externalIds) =>
                UpsertRowsAsync(connection, tx, table.Id, userId, job.Via, keys, known, payloads, externalIds));
        }

        await TouchTableAsync(connection, table.Id, userId, null, CancellationToken.None, tx);
        await FinishInAsync(connection, tx, job);
        await tx.CommitAsync();
        await AnalyzeAsync(connection, table.Id);

        async IAsyncEnumerable<(string, string?)> Payloads()
        {
            await foreach (var record in data.AllAsync())
            {
                var values = new Dictionary<string, object?>(StringComparer.Ordinal);
                var missingRequired = false;
                foreach (var column in table.Columns)
                {
                    var raw = mapping.TryGetValue(column.Key, out var field) ? record.Values.GetValueOrDefault(field) : null;
                    // A column with its own sheet gets its line rows below, once the row's key is known.
                    var typed = lineItems?.ContainsKey(column.Key) == true ? null : ToTyped(column, raw);
                    if (typed is null && column.Required && lineItems?.ContainsKey(column.Key) != true)
                        missingRequired = true;
                    values[column.Key] = typed;
                }

                if (missingRequired || values.Values.All(v => v is null))
                {
                    job.Skipped++;
                    continue;
                }

                var json = JsonSerializer.Serialize(values, JsonOptions);
                if (lineItems is not null && keys.Count > 0 && KeyOfJson(keys, json) is { } rowKey)
                {
                    foreach (var (columnKey, groups) in lineItems)
                        values[columnKey] = groups.GetValueOrDefault(rowKey);
                    json = JsonSerializer.Serialize(values, JsonOptions);
                }

                // A record without its key can't be matched to a row.
                if (keys.Count > 0 && KeyOfJson(keys, json) is null)
                    job.Skipped++;
                else
                    yield return (json, record.ExternalId);
            }
        }
    }

    /// <summary>The key of every row the table already has, to the row's id.</summary>
    private static async Task<Dictionary<string, Guid>> LoadKeysAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, IReadOnlyList<DataTableColumnDto> keys)
    {
        var select = string.Join(", ", keys.Select((_, i) => $"r.data->>@K{i}"));
        await using var cmd = new NpgsqlCommand(
            $"SELECT r.id, {select} FROM workflow.data_table_rows r WHERE r.table_id = @TableId ORDER BY r.row_no;",
            connection, tx) { CommandTimeout = WriteTimeout };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        for (var i = 0; i < keys.Count; i++)
            cmd.Parameters.AddWithValue($"@K{i}", keys[i].Key);
        var known = new Dictionary<string, Guid>(StringComparer.Ordinal);
        await using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            var parts = new List<string>(keys.Count);
            for (var i = 0; i < keys.Count; i++)
                if (KeyPart(reader.IsDBNull(i + 1) ? null : reader.GetString(i + 1)) is { } part)
                    parts.Add(part);
            if (parts.Count == keys.Count)
                known.TryAdd(string.Join('\u001f', parts), reader.GetGuid(0));
        }

        return known;
    }

    /// <summary>Adds the records whose key is new and updates the rows whose key is already there.</summary>
    private static async Task UpsertRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<DataTableColumnDto> keys, Dictionary<string, Guid> known,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds)
    {
        // Within a batch, the last record of a key wins; a row added by it is still added, not updated.
        var batch = new Dictionary<Guid, (string Payload, string? ExternalId, bool IsNew)>();
        for (var i = 0; i < payloads.Count; i++)
        {
            var key = KeyOfJson(keys, payloads[i])!;
            if (known.TryGetValue(key, out var existing))
            {
                var isNew = batch.TryGetValue(existing, out var previous) && previous.IsNew;
                batch[existing] = (payloads[i], externalIds[i], isNew);
            }
            else
            {
                var id = Guid.NewGuid();
                known[key] = id;
                batch[id] = (payloads[i], externalIds[i], true);
            }
        }

        var added = batch.Where(b => b.Value.IsNew).ToList();
        var updated = batch.Where(b => !b.Value.IsNew).ToList();
        if (added.Count > 0)
            await ExecuteIdRowsAsync("""
                INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, source_data, created_by, created_at_utc, modified_by, modified_at_utc, modified_via)
                SELECT x.id, @TableId, x.ext, x.payload::jsonb, NULL, @UserId, now(), @UserId, now(), @Via
                FROM unnest(@Ids, @Payloads, @ExternalIds) AS x(id, payload, ext);
                """, connection, tx, tableId, userId, via, added);
        if (updated.Count > 0)
            await ExecuteIdRowsAsync("""
                UPDATE workflow.data_table_rows r
                SET data = x.payload::jsonb, modified_by = @UserId, modified_agent = NULL, modified_via = @Via, modified_at_utc = now()
                FROM unnest(@Ids, @Payloads, @ExternalIds) AS x(id, payload, ext)
                WHERE r.table_id = @TableId AND r.id = x.id;
                """, connection, tx, tableId, userId, via, updated);
    }

    private static async Task ExecuteIdRowsAsync(
        string sql, NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<KeyValuePair<Guid, (string Payload, string? ExternalId, bool IsNew)>> rows)
    {
        await using var cmd = new NpgsqlCommand(sql, connection, tx) { CommandTimeout = WriteTimeout };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)via ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Ids", NpgsqlDbType.Array | NpgsqlDbType.Uuid, rows.Select(r => r.Key).ToArray());
        cmd.Parameters.AddWithValue("@Payloads", NpgsqlDbType.Array | NpgsqlDbType.Text, rows.Select(r => r.Value.Payload).ToArray());
        cmd.Parameters.AddWithValue("@ExternalIds", NpgsqlDbType.Array | NpgsqlDbType.Text, rows.Select(r => (object?)r.Value.ExternalId ?? DBNull.Value).ToArray());
        await cmd.ExecuteNonQueryAsync();
    }

    private async Task SyncInternalAsync(
        NpgsqlConnection connection, Guid tenantId, Guid id, Guid userId, CancellationToken cancellationToken,
        bool throwOnError = true, TableJob? job = null)
    {
        var (columns, source) = await LoadSyncInfoAsync(connection, tenantId, id, cancellationToken);
        try
        {
            await using var data = await ReadSourceAsync(source, cancellationToken);
            await WriteSyncAsync(connection, id, userId, columns, source, data, job);
        }
        catch (Exception ex) when (
            ex is InvalidOperationException or ArgumentException or NotSupportedException or HttpRequestException || IsBadFile(ex))
        {
            var message = IsBadFile(ex) ? "The file could not be read." : ex.Message;
            await SetSyncErrorAsync(connection, id, message, cancellationToken);
            if (throwOnError)
                throw new ArgumentException($"Sync failed: {message}", ex);
            return;
        }

        await RegisterWebhookAccountAsync(tenantId, source, cancellationToken);
    }

    private static async Task WriteSyncAsync(
        NpgsqlConnection connection, Guid id, Guid userId, IReadOnlyList<DataTableColumnDto> columns, DataTableSourceDto source,
        SourceRecords data, TableJob? job)
    {
        // A table saved without columns takes every source field as a column.
        var keep = columns.Count > 0
            ? columns
            : AutoColumns(data);

        // Older columns have no SourceField: match them to the field whose key they were made from.
        var bySlug = data.Fields.GroupBy(Slug).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        keep = keep
            .Select(c => c.SourceField is null && bySlug.TryGetValue(c.Key, out var f) ? c with { SourceField = f } : c)
            .ToList();

        await EnsureStorageAsync(connection, id, CancellationToken.None);
        await using var tx = await BeginWriteAsync(connection, id);
        if (source.SyncMode == DataTableSyncModes.New)
        {
            await WriteRowsAsync(Payloads(), job, (payloads, externalIds) =>
                MergeRowsAsync(connection, tx, id, userId, job?.Via, payloads, externalIds));
        }
        else
        {
            // Replace only the rows that came from the source; rows people added stay.
            await using (var del = new NpgsqlCommand(
                "DELETE FROM workflow.data_table_rows WHERE table_id = @TableId AND source_data IS NOT NULL;", connection, tx))
            {
                del.CommandTimeout = WriteTimeout;
                del.Parameters.AddWithValue("@TableId", id);
                await del.ExecuteNonQueryAsync();
            }

            await WriteRowsAsync(Payloads(), job, (payloads, externalIds) =>
                InsertRowsAsync(connection, tx, id, userId, job?.Via, payloads, externalIds, fromSource: true));
        }

        const string updateSql = """
            UPDATE workflow.data_tables
            SET row_count = (SELECT COUNT(*) FROM workflow.data_table_rows WHERE table_id = @TableId), last_synced_at_utc = now(), last_sync_error = NULL,
                columns_json = @Columns, modified_by = @UserId, modified_at_utc = now()
            WHERE id = @TableId;
            """;
        await using (var upd = new NpgsqlCommand(updateSql, connection, tx) { CommandTimeout = WriteTimeout })
        {
            upd.Parameters.AddWithValue("@TableId", id);
            upd.Parameters.AddWithValue("@UserId", userId);
            upd.Parameters.AddWithValue("@Columns", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(keep, JsonOptions));
            await upd.ExecuteNonQueryAsync();
        }

        if (job is not null)
            await FinishInAsync(connection, tx, job);
        await tx.CommitAsync();
        await AnalyzeAsync(connection, id);

        async IAsyncEnumerable<(string, string?)> Payloads()
        {
            await foreach (var row in data.AllAsync())
                yield return (
                    JsonSerializer.Serialize(
                        keep.ToDictionary(
                            c => c.Key,
                            c => ToTyped(c, c.SourceField is null ? null : row.Values.GetValueOrDefault(c.SourceField))),
                        JsonOptions),
                    row.ExternalId);
        }
    }

    private static async Task WriteRowsAsync(
        IAsyncEnumerable<(string Payload, string? ExternalId)> rows, TableJob? job,
        Func<IReadOnlyList<string>, IReadOnlyList<string?>, Task> write)
    {
        var payloads = new List<string>(WriteBatch);
        var externalIds = new List<string?>(WriteBatch);
        await foreach (var (payload, externalId) in rows)
        {
            payloads.Add(payload);
            externalIds.Add(externalId);
            if (payloads.Count == WriteBatch)
                await FlushAsync();
        }

        await FlushAsync();

        async Task FlushAsync()
        {
            if (payloads.Count == 0)
                return;
            await write(payloads, externalIds);
            if (job is not null)
                job.Rows += payloads.Count;
            payloads.Clear();
            externalIds.Clear();
        }
    }

    /// <summary>
    /// NEW sync mode: adds records the table doesn't have yet and updates a row only when its record
    /// changed in the source (matched on the record's id), so edits made here stay until then. Rows people
    /// added are never touched. Records without an id are added only when no source row holds the same values.
    /// </summary>
    private static async Task MergeRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds)
    {
        const string mergeSql = """
            WITH src AS (
                SELECT DISTINCT ON (COALESCE(x.ext, x.payload)) x.payload::jsonb AS data, x.ext, x.ord
                FROM unnest(@Payloads, @ExternalIds) WITH ORDINALITY AS x(payload, ext, ord)
                ORDER BY COALESCE(x.ext, x.payload), x.ord
            ),
            upd AS (
                UPDATE workflow.data_table_rows r
                SET data = src.data, source_data = src.data, modified_by = @UserId, modified_agent = NULL, modified_via = @Via, modified_at_utc = now()
                FROM src
                WHERE r.table_id = @TableId AND src.ext IS NOT NULL AND r.external_id = src.ext
                  AND r.source_data IS DISTINCT FROM src.data
                RETURNING r.id
            ),
            added AS (
                SELECT src.* FROM src
                WHERE src.ext IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM workflow.data_table_rows r
                    WHERE r.table_id = @TableId AND r.external_id = src.ext)
                UNION ALL
                SELECT src.* FROM src
                WHERE src.ext IS NULL AND NOT EXISTS (
                    SELECT 1 FROM workflow.data_table_rows r
                    WHERE r.table_id = @TableId AND r.external_id IS NULL AND r.source_data = src.data)
            )
            INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, source_data, created_by, created_at_utc, modified_by, modified_at_utc, modified_via)
            SELECT gen_random_uuid(), @TableId, ext, data, data, @UserId, now(), @UserId, now(), @Via
            FROM added
            ORDER BY ord;
            """;
        await ExecuteRowsAsync(mergeSql, connection, tx, tableId, userId, via, payloads, externalIds);
    }

    private static Task InsertRowsAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds, bool fromSource = false) =>
        // Synced rows also keep their source values, so later syncs can tell them from rows people added.
        ExecuteRowsAsync($"""
            INSERT INTO workflow.data_table_rows (id, table_id, external_id, data, source_data, created_by, created_at_utc, modified_by, modified_at_utc, modified_via)
            SELECT gen_random_uuid(), @TableId, x.ext, x.payload::jsonb, {(fromSource ? "x.payload::jsonb" : "NULL")}, @UserId, now(), @UserId, now(), @Via
            FROM unnest(@Payloads, @ExternalIds) WITH ORDINALITY AS x(payload, ext, ord)
            ORDER BY x.ord;
            """, connection, tx, tableId, userId, via, payloads, externalIds);

    private static async Task ExecuteRowsAsync(
        string sql, NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId, Guid userId, string? via,
        IReadOnlyList<string> payloads, IReadOnlyList<string?> externalIds)
    {
        await using var cmd = new NpgsqlCommand(sql, connection, tx) { CommandTimeout = WriteTimeout };
        cmd.Parameters.AddWithValue("@TableId", tableId);
        cmd.Parameters.AddWithValue("@UserId", userId);
        cmd.Parameters.Add(new NpgsqlParameter("@Via", NpgsqlDbType.Varchar) { Value = (object?)via ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Payloads", NpgsqlDbType.Array | NpgsqlDbType.Text, payloads.ToArray());
        cmd.Parameters.AddWithValue("@ExternalIds", NpgsqlDbType.Array | NpgsqlDbType.Text, externalIds.Select(e => (object?)e ?? DBNull.Value).ToArray());
        await cmd.ExecuteNonQueryAsync();
    }

    /// <summary>A transaction that writes many rows of one table, one such at a time for it.</summary>
    private static async Task<NpgsqlTransaction> BeginWriteAsync(NpgsqlConnection connection, Guid tableId)
    {
        var tx = await connection.BeginTransactionAsync();
        await LockWriteAsync(connection, tx, tableId);
        return tx;
    }

    private static async Task LockWriteAsync(NpgsqlConnection connection, NpgsqlTransaction tx, Guid tableId)
    {
        await using var cmd = new NpgsqlCommand(
            "SELECT pg_advisory_xact_lock(hashtext(@Key));", connection, tx) { CommandTimeout = WriteTimeout };
        cmd.Parameters.AddWithValue("@Key", $"workflow.data_table_rows:{tableId:N}");
        await cmd.ExecuteNonQueryAsync();
    }

    /// <summary>Gives the table its own storage when it has none yet. While others are using it, it can wait for the next time.</summary>
    private static async Task EnsureStorageAsync(NpgsqlConnection connection, Guid tableId, CancellationToken cancellationToken)
    {
        try
        {
            await using var cmd = new NpgsqlCommand(DataTableSchemaSql.EnsureStorage(tableId), connection) { CommandTimeout = 300 };
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.LockNotAvailable)
        {
            // Its rows go to the default part until then.
        }
    }

    /// <summary>Tells the database about the new rows, so it keeps choosing fast ways to read them.</summary>
    private static async Task AnalyzeAsync(NpgsqlConnection connection, Guid tableId)
    {
        try
        {
            await using var cmd = new NpgsqlCommand($"ANALYZE workflow.data_table_rows_{tableId:N};", connection) { CommandTimeout = 300 };
            await cmd.ExecuteNonQueryAsync();
        }
        catch (Exception ex) when (ex is NpgsqlException or TimeoutException)
        {
            // Only speed depends on it.
        }
    }
}
