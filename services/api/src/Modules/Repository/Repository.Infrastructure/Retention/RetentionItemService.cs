using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// Per-document retention state: legal hold, unhide, restore from the bin, the Hidden &amp; Bin list and the history.
/// A restored or unhidden document is exempt from retention from then on, so it is not hidden again the next day.
/// </summary>
public sealed class RetentionItemService : IRetentionItemService
{
    private readonly Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> _loadRepository;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly TimeProvider _clock;

    public RetentionItemService(IStaticRepositoryProvisioner provisioner, ITenantConnectionProvider connectionProvider, TimeProvider clock)
        : this(provisioner.GetRepositoryAsync, connectionProvider, clock)
    {
    }

    internal RetentionItemService(
        Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> loadRepository,
        ITenantConnectionProvider connectionProvider,
        TimeProvider clock)
    {
        _loadRepository = loadRepository;
        _connectionProvider = connectionProvider;
        _clock = clock;
    }

    public async Task<RetentionItemStateDto?> GetStateAsync(Guid repositoryId, Guid tenantId, Guid itemId, CancellationToken cancellationToken = default)
    {
        var repository = await _loadRepository(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        if (!RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            return null;

        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);

        var columns = await RepositoryItemTableColumns.LoadAsync(connection, repository.ItemsTableName, cancellationToken);
        if (columns.Count == 0)
            return null;
        var table = RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName);
        if (!RetentionSchema.ItemColumns.All(columns.Contains))
        {
            await using var exists = new NpgsqlCommand($"SELECT 1 FROM {table} WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId;", connection);
            exists.Parameters.AddWithValue("@ItemId", itemId);
            exists.Parameters.AddWithValue("@TenantId", tenantId);
            exists.Parameters.AddWithValue("@RepositoryId", repositoryId);
            return await exists.ExecuteScalarAsync(cancellationToken) == null
                ? null
                : new RetentionItemStateDto(itemId, false, false, false, false);
        }

        await using var cmd = new NpgsqlCommand($"""
            SELECT legal_hold, retention_exempt, archived_at_utc IS NOT NULL AND is_deleted = false, is_deleted AND purge_after_utc IS NOT NULL
            FROM {table} WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId;
            """, connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
        return await r.ReadAsync(cancellationToken)
            ? new RetentionItemStateDto(itemId, r.GetBoolean(0), r.GetBoolean(1), r.GetBoolean(2), r.GetBoolean(3))
            : null;
    }

    public async Task<RetentionItemStateDto?> SetLegalHoldAsync(
        Guid repositoryId, Guid tenantId, Guid itemId, bool on, string? reason, Guid? userId, CancellationToken cancellationToken = default)
    {
        var (repository, connection) = await OpenFolderAsync(repositoryId, tenantId, cancellationToken);
        await using (connection)
        {
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);
            var name = await UpdateAsync(connection, tx, repository, tenantId, itemId,
                "legal_hold = @On", "legal_hold IS DISTINCT FROM @On", cmd => cmd.Parameters.AddWithValue("@On", on), cancellationToken);
            if (name.Found && name.Changed)
            {
                if (on)
                    await CancelPendingAsync(connection, tx, repositoryId, tenantId, itemId, userId, "The document was put on legal hold.", cancellationToken);
                await AuditAsync(connection, tx, tenantId, repositoryId, itemId, name.FileName,
                    on ? RetentionAuditEvents.HoldOn : RetentionAuditEvents.HoldOff, userId, new { reason }, cancellationToken);
            }

            await tx.CommitAsync(cancellationToken);
            return name.Found ? await StateAsync(connection, repository, tenantId, itemId, cancellationToken) : null;
        }
    }

    public async Task<RetentionItemStateDto?> UnhideAsync(Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default)
    {
        var (repository, connection) = await OpenFolderAsync(repositoryId, tenantId, cancellationToken);
        await using (connection)
        {
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);
            var result = await UpdateAsync(connection, tx, repository, tenantId, itemId,
                "archived_at_utc = NULL, retention_exempt = true, modified_at_utc = @Now, modified_by = COALESCE(@Actor, modified_by)",
                "archived_at_utc IS NOT NULL",
                cmd =>
                {
                    cmd.Parameters.AddWithValue("@Now", _clock.GetUtcNow());
                    cmd.Parameters.Add(new NpgsqlParameter("@Actor", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
                },
                cancellationToken);
            if (result.Changed)
                await AuditAsync(connection, tx, tenantId, repositoryId, itemId, result.FileName, RetentionAuditEvents.Unhidden, userId, null, cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return result.Found ? await StateAsync(connection, repository, tenantId, itemId, cancellationToken) : null;
        }
    }

    public async Task<RetentionItemStateDto?> RestoreAsync(Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, CancellationToken cancellationToken = default)
    {
        var (repository, connection) = await OpenFolderAsync(repositoryId, tenantId, cancellationToken);
        await using (connection)
        {
            await using var tx = await connection.BeginTransactionAsync(cancellationToken);
            // Only what retention put in the bin (purge date set). Manual deletes are outside retention (decision D1).
            var result = await UpdateAsync(connection, tx, repository, tenantId, itemId,
                "is_deleted = false, deleted_at_utc = NULL, purge_after_utc = NULL, retention_exempt = true, modified_at_utc = @Now, modified_by = COALESCE(@Actor, modified_by)",
                "is_deleted = true AND purge_after_utc IS NOT NULL",
                cmd =>
                {
                    cmd.Parameters.AddWithValue("@Now", _clock.GetUtcNow());
                    cmd.Parameters.Add(new NpgsqlParameter("@Actor", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
                },
                cancellationToken);
            if (result.Changed)
            {
                // An approved permanent delete waiting for the purge is called off too.
                await using var cancel = new NpgsqlCommand("""
                    UPDATE repository."RetentionApprovals"
                    SET "Status" = 'cancelled', "DecisionNote" = 'Restored before the purge', "DecidedBy" = @UserId, "DecidedAtUtc" = now()
                    WHERE "RepositoryId" = @RepositoryId AND "ItemId" = @ItemId AND "TenantId" = @TenantId AND "Status" = 'approved';
                    """, connection, tx);
                cancel.Parameters.Add(new NpgsqlParameter("@UserId", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
                cancel.Parameters.AddWithValue("@RepositoryId", repositoryId);
                cancel.Parameters.AddWithValue("@ItemId", itemId);
                cancel.Parameters.AddWithValue("@TenantId", tenantId);
                await cancel.ExecuteNonQueryAsync(cancellationToken);
                await AuditAsync(connection, tx, tenantId, repositoryId, itemId, result.FileName, RetentionAuditEvents.Restored, userId, null, cancellationToken);
            }
            else if (result.Found)
            {
                await using var byHand = new NpgsqlCommand($"""
                    SELECT is_deleted AND purge_after_utc IS NULL
                    FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)}
                    WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId;
                    """, connection, tx);
                byHand.Parameters.AddWithValue("@ItemId", itemId);
                byHand.Parameters.AddWithValue("@TenantId", tenantId);
                byHand.Parameters.AddWithValue("@RepositoryId", repositoryId);
                if (await byHand.ExecuteScalarAsync(cancellationToken) is true)
                    throw new RetentionNotRestorableException();
            }

            await tx.CommitAsync(cancellationToken);
            return result.Found ? await StateAsync(connection, repository, tenantId, itemId, cancellationToken) : null;
        }
    }

    public async Task<IReadOnlyList<RetentionStoredItemDto>> ListHiddenAndBinAsync(
        Guid repositoryId, Guid tenantId, string? kind, CancellationToken cancellationToken = default)
    {
        var (repository, connection) = await OpenFolderAsync(repositoryId, tenantId, cancellationToken);
        await using (connection)
        {
            if (!await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken))
                return Array.Empty<RetentionStoredItemDto>();

            var filter = (kind ?? string.Empty).Trim().ToLowerInvariant() switch
            {
                "hidden" => "i.archived_at_utc IS NOT NULL AND i.is_deleted = false",
                "bin" or "trash" => "i.is_deleted = true AND i.purge_after_utc IS NOT NULL",
                _ => "((i.archived_at_utc IS NOT NULL AND i.is_deleted = false) OR (i.is_deleted = true AND i.purge_after_utc IS NOT NULL))"
            };
            await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);
            var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repository.ItemsTableName, cancellationToken);
            // Up to 8 fields are read; the first 3 that have a value make the summary (empty fields are skipped).
            var summaryFields = FieldColumns(repository, tableColumns).Take(8).ToList();
            var summarySelect = string.Concat(summaryFields.Select((f, n) => $", i.{RepositorySqlHelper.PhysicalColumnRef(f.Column)}::text AS s{n}"));
            // The policy that hid or binned the document: its latest hidden / trashed / approved-removal event.
            var sql = $"""
                SELECT i.id, i.file_name, i.is_deleted, COALESCE(i.deleted_at_utc, i.archived_at_utc), i.purge_after_utc, i.legal_hold,
                       p."PolicyId", p."PolicyName", i.created_at_utc{summarySelect}
                FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)} i
                LEFT JOIN LATERAL (
                    SELECT a."PolicyId", a."PolicyName"
                    FROM repository."RetentionAudit" a
                    WHERE a."TenantId" = @TenantId AND a."RepositoryId" = @RepositoryId AND a."ItemId" = i.id
                      AND a."PolicyId" IS NOT NULL AND a."DryRun" = false
                      AND a."Event" IN ('{RetentionAuditEvents.Hidden}', '{RetentionAuditEvents.Trashed}', '{RetentionAuditEvents.PurgeScheduled}')
                    ORDER BY a."CreatedAtUtc" DESC, a."Id" DESC
                    LIMIT 1) p ON true
                WHERE i.repository_id = @RepositoryId AND i.tenant_id = @TenantId AND {filter}
                ORDER BY COALESCE(i.deleted_at_utc, i.archived_at_utc) DESC, i.id
                LIMIT 1000;
                """;
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            var now = _clock.GetUtcNow().UtcDateTime;
            var list = new List<RetentionStoredItemDto>();
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var inBin = reader.GetBoolean(2);
                DateTime? purge = reader.IsDBNull(4) ? null : reader.GetDateTime(4);
                list.Add(new RetentionStoredItemDto(
                    reader.GetGuid(0),
                    reader.IsDBNull(1) ? null : reader.GetString(1),
                    inBin ? "bin" : "hidden",
                    reader.IsDBNull(3) ? now : reader.GetDateTime(3),
                    inBin ? purge : null,
                    inBin && purge.HasValue ? Math.Max(0, (int)Math.Ceiling((purge.Value - now).TotalDays)) : null,
                    reader.GetBoolean(5),
                    reader.IsDBNull(6) ? null : reader.GetGuid(6),
                    reader.IsDBNull(7) ? null : reader.GetString(7),
                    reader.IsDBNull(8) ? null : reader.GetDateTime(8),
                    Summary(reader, 9, summaryFields.Count)));
            }

            return list;
        }
    }

    public async Task<RetentionAuditPage> ListAuditAsync(
        Guid repositoryId, Guid tenantId, Guid? itemId, int page, int pageSize, CancellationToken cancellationToken = default)
    {
        _ = await _loadRepository(repositoryId, tenantId, cancellationToken) ?? throw new InvalidOperationException("Repository not found.");
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 200);
        await using var connection = await OpenAsync(cancellationToken);

        const string where = """
            WHERE "TenantId" = @TenantId AND "RepositoryId" = @RepositoryId AND (@ItemId IS NULL OR "ItemId" = @ItemId)
            """;
        void Bind(NpgsqlCommand c)
        {
            c.Parameters.AddWithValue("@TenantId", tenantId);
            c.Parameters.AddWithValue("@RepositoryId", repositoryId);
            c.Parameters.Add(new NpgsqlParameter("@ItemId", NpgsqlDbType.Uuid) { Value = (object?)itemId ?? DBNull.Value });
        }

        int total;
        await using (var count = new NpgsqlCommand($"""SELECT count(*) FROM repository."RetentionAudit" {where};""", connection))
        {
            Bind(count);
            total = Convert.ToInt32(await count.ExecuteScalarAsync(cancellationToken));
        }

        var entries = new List<RetentionAuditEntryDto>();
        await using (var cmd = new NpgsqlCommand($"""
            SELECT "Id", "RepositoryId", "ItemId", "ItemName", "PolicyId", "PolicyName", "RunId", "Event", "ActorUserId",
                   "ActorKind", "DryRun", "DetailsJson"::text, "CreatedAtUtc"
            FROM repository."RetentionAudit" {where}
            ORDER BY "CreatedAtUtc" DESC, "Id" DESC
            LIMIT @Take OFFSET @Skip;
            """, connection))
        {
            Bind(cmd);
            cmd.Parameters.AddWithValue("@Take", pageSize);
            cmd.Parameters.AddWithValue("@Skip", (page - 1) * pageSize);
            await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await r.ReadAsync(cancellationToken))
                entries.Add(new RetentionAuditEntryDto(
                    r.GetInt64(0), r.GetGuid(1), r.IsDBNull(2) ? null : r.GetGuid(2), r.IsDBNull(3) ? null : r.GetString(3),
                    r.IsDBNull(4) ? null : r.GetGuid(4), r.IsDBNull(5) ? null : r.GetString(5), r.IsDBNull(6) ? null : r.GetGuid(6),
                    r.GetString(7), r.IsDBNull(8) ? null : r.GetGuid(8), r.GetString(9), r.GetBoolean(10),
                    r.IsDBNull(11) ? null : r.GetString(11), r.GetDateTime(12)));
        }

        return new RetentionAuditPage(page, pageSize, total, entries);
    }

    public async Task<RetentionItemDetailsDto?> GetDetailsAsync(
        Guid repositoryId, Guid tenantId, Guid itemId, CancellationToken cancellationToken = default)
    {
        var (repository, connection) = await OpenFolderAsync(repositoryId, tenantId, cancellationToken);
        await using (connection)
        {
            var tableColumns = await RepositoryItemTableColumns.LoadAsync(connection, repository.ItemsTableName, cancellationToken);
            var fields = FieldColumns(repository, tableColumns).Take(40).ToList();
            var fieldSelect = string.Concat(fields.Select((f, n) => $", i.{RepositorySqlHelper.PhysicalColumnRef(f.Column)}::text AS f{n}"));
            var col = (string name, string fallback) => tableColumns.Contains(name) ? $"i.{name}" : fallback;
            var sql = $"""
                SELECT i.file_name, {col("file_type", "NULL::text")}, {col("file_size", "NULL::bigint")}::bigint, i.created_at_utc, i.created_by,
                       i.is_deleted, i.archived_at_utc, i.deleted_at_utc, i.purge_after_utc, i.legal_hold,
                       {col("file_path", "NULL::text")} IS NOT NULL AND {col("file_path", "NULL::text")} <> '',
                       (SELECT a."PolicyName" FROM repository."RetentionAudit" a
                        WHERE a."TenantId" = @TenantId AND a."ItemId" = i.id AND a."PolicyId" IS NOT NULL AND a."DryRun" = false
                          AND a."Event" IN ('{RetentionAuditEvents.Hidden}', '{RetentionAuditEvents.Trashed}', '{RetentionAuditEvents.PurgeScheduled}')
                        ORDER BY a."CreatedAtUtc" DESC, a."Id" DESC LIMIT 1){fieldSelect}
                FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)} i
                WHERE i.id = @ItemId AND i.repository_id = @RepositoryId AND i.tenant_id = @TenantId
                  AND {RepositoryItemVisibility.PredicateIncludingRetained(tableColumns, "i")};
                """;
            await using var cmd = new NpgsqlCommand(sql, connection);
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);

            string? fileName, fileType; long? size; DateTime? uploaded; Guid? createdBy; bool deleted, hold, hasFile;
            DateTime? archivedAt, deletedAt, purgeAfter; string? policyName;
            var values = new List<RetentionFieldValueDto>();
            await using (var r = await cmd.ExecuteReaderAsync(cancellationToken))
            {
                if (!await r.ReadAsync(cancellationToken))
                    return null;
                fileName = r.IsDBNull(0) ? null : r.GetString(0);
                fileType = r.IsDBNull(1) ? null : r.GetString(1);
                size = r.IsDBNull(2) ? null : r.GetInt64(2);
                uploaded = r.IsDBNull(3) ? null : r.GetDateTime(3);
                createdBy = r.IsDBNull(4) ? null : r.GetGuid(4);
                deleted = r.GetBoolean(5);
                archivedAt = r.IsDBNull(6) ? null : r.GetDateTime(6);
                deletedAt = r.IsDBNull(7) ? null : r.GetDateTime(7);
                purgeAfter = r.IsDBNull(8) ? null : r.GetDateTime(8);
                hold = !r.IsDBNull(9) && r.GetBoolean(9);
                hasFile = !r.IsDBNull(10) && r.GetBoolean(10);
                policyName = r.IsDBNull(11) ? null : r.GetString(11);
                for (var n = 0; n < fields.Count; n++)
                {
                    var v = r.IsDBNull(12 + n) ? null : r.GetString(12 + n)?.Trim();
                    if (!string.IsNullOrEmpty(v))
                        values.Add(new RetentionFieldValueDto(fields[n].Label, v.Length > 300 ? v[..300] + "…" : v));
                }
            }

            string? uploadedBy = null;
            if (createdBy is { } uid && uid != Guid.Empty)
            {
                var names = await RepositoryUserNameResolver.ResolveDisplayNamesAsync(connection, new[] { uid }, cancellationToken);
                uploadedBy = names.TryGetValue(uid, out var name) ? name : null;
            }

            var inBin = deleted && purgeAfter.HasValue;
            var now = _clock.GetUtcNow().UtcDateTime;
            return new RetentionItemDetailsDto(
                itemId, fileName, fileType, size,
                inBin ? "bin" : archivedAt.HasValue ? "archived" : "active",
                uploaded, uploadedBy,
                inBin ? deletedAt : archivedAt,
                inBin && purgeAfter.HasValue ? Math.Max(0, (int)Math.Ceiling((purgeAfter.Value - now).TotalDays)) : null,
                hold, hasFile, policyName, values);
        }
    }

    /// <summary>The folder's own fields that exist as columns, folder-structure fields first (they identify a document best).</summary>
    private static IEnumerable<(string Label, string Column)> FieldColumns(RepositoryDetailDto repository, HashSet<string> tableColumns) =>
        repository.Fields
            .OrderByDescending(f => f.IncludeInFolderStructure)
            .ThenBy(f => f.OrderId ?? int.MaxValue)
            .ThenBy(f => f.Level)
            .Select(f => (Label: f.Name, Column: tableColumns.FirstOrDefault(c => string.Equals(c, f.SqlColumnName, StringComparison.OrdinalIgnoreCase))))
            // Names come from information_schema; a quote would break the quoted identifier, so such a column is skipped.
            .Where(f => f.Column != null && !f.Column.Contains('"'))
            .Select(f => (f.Label, f.Column!));

    private static string? Summary(NpgsqlDataReader reader, int first, int count)
    {
        var parts = new List<string>();
        for (var n = 0; n < count; n++)
        {
            if (reader.IsDBNull(first + n))
                continue;
            var v = reader.GetString(first + n).Trim();
            if (v.Length > 0)
                parts.Add(v.Length > 60 ? v[..60] + "…" : v);
            if (parts.Count == 3)
                break;
        }
        return parts.Count == 0 ? null : string.Join(" · ", parts);
    }

    public async Task<IReadOnlyList<RetentionRunDto>> ListRunsAsync(
        Guid repositoryId, Guid tenantId, int take, CancellationToken cancellationToken = default)
    {
        _ = await _loadRepository(repositoryId, tenantId, cancellationToken) ?? throw new InvalidOperationException("Repository not found.");
        take = Math.Clamp(take, 1, 50);
        await using var connection = await OpenAsync(cancellationToken);

        // A run's time comes from its own audit rows: the RetentionRuns row is reused by a later run the same day.
        const string sql = """
            WITH runs AS (
                SELECT "RunId", min("CreatedAtUtc") AS started, max("CreatedAtUtc") AS ended, bool_or("DryRun") AS dry
                FROM repository."RetentionAudit"
                WHERE "TenantId" = @TenantId AND "RepositoryId" = @RepositoryId AND "RunId" IS NOT NULL
                GROUP BY "RunId"
                ORDER BY started DESC
                LIMIT @Take)
            SELECT runs."RunId", runs.started, runs.ended, runs.dry, rr."Kind",
                   a."PolicyId", a."PolicyName", a."ItemId", a."ItemName", a."Event", a."CreatedAtUtc"
            FROM runs
            JOIN repository."RetentionAudit" a
              ON a."RunId" = runs."RunId" AND a."TenantId" = @TenantId AND a."RepositoryId" = @RepositoryId
            LEFT JOIN repository."RetentionRuns" rr ON rr."Id" = runs."RunId"
            ORDER BY runs.started DESC, a."CreatedAtUtc", a."Id"
            LIMIT 10000;
            """;
        var rows = new List<(Guid RunId, DateTime Started, DateTime Ended, bool Dry, string? Kind, Guid? PolicyId, string? PolicyName, RetentionRunItemDto Item)>();
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@Take", take);
            await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await r.ReadAsync(cancellationToken))
                rows.Add((r.GetGuid(0), r.GetDateTime(1), r.GetDateTime(2), r.GetBoolean(3), r.IsDBNull(4) ? null : r.GetString(4),
                    r.IsDBNull(5) ? null : r.GetGuid(5), r.IsDBNull(6) ? null : r.GetString(6),
                    new RetentionRunItemDto(r.IsDBNull(7) ? null : r.GetGuid(7), r.IsDBNull(8) ? null : r.GetString(8), r.GetString(9), r.GetDateTime(10))));
        }

        return rows
            .GroupBy(x => x.RunId)
            .Select(run =>
            {
                var first = run.First();
                var policies = run
                    .GroupBy(x => x.PolicyId)
                    .Select(p => new RetentionRunPolicyDto(
                        p.Key,
                        p.Select(x => x.PolicyName).LastOrDefault(n => !string.IsNullOrEmpty(n)),
                        p.Select(x => x.Item.ItemId).Where(id => id.HasValue).Distinct().Count(),
                        p.Select(x => x.Item).ToList()))
                    .OrderByDescending(p => p.PolicyId.HasValue)
                    .ThenBy(p => p.PolicyName, StringComparer.OrdinalIgnoreCase)
                    .ToList();
                var kind = first.Kind ?? (policies.All(p => p.PolicyId == null) ? "purge" : null);
                return new RetentionRunDto(run.Key, kind, first.Dry, first.Started, first.Ended,
                    run.Select(x => x.Item.ItemId).Where(id => id.HasValue).Distinct().Count(), policies);
            })
            .ToList();
    }

    private sealed record UpdateResult(bool Found, bool Changed, string? FileName);

    /// <summary>Applies <paramref name="set"/> when <paramref name="when"/> holds; reports whether the item exists at all.</summary>
    private static async Task<UpdateResult> UpdateAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, RepositoryDetailDto repository, Guid tenantId, Guid itemId,
        string set, string when, Action<NpgsqlCommand> bind, CancellationToken cancellationToken)
    {
        var table = RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName);
        await using (var cmd = new NpgsqlCommand($"""
            UPDATE {table} SET {set}
            WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId AND {when}
            RETURNING file_name;
            """, connection, tx))
        {
            cmd.Parameters.AddWithValue("@ItemId", itemId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repository.Id);
            bind(cmd);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
                return new UpdateResult(true, true, reader.IsDBNull(0) ? null : reader.GetString(0));
        }

        await using var exists = new NpgsqlCommand($"SELECT file_name FROM {table} WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId;", connection, tx);
        exists.Parameters.AddWithValue("@ItemId", itemId);
        exists.Parameters.AddWithValue("@TenantId", tenantId);
        exists.Parameters.AddWithValue("@RepositoryId", repository.Id);
        await using var r = await exists.ExecuteReaderAsync(cancellationToken);
        return await r.ReadAsync(cancellationToken)
            ? new UpdateResult(true, false, r.IsDBNull(0) ? null : r.GetString(0))
            : new UpdateResult(false, false, null);
    }

    private static async Task<RetentionItemStateDto> StateAsync(
        NpgsqlConnection connection, RepositoryDetailDto repository, Guid tenantId, Guid itemId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand($"""
            SELECT legal_hold, retention_exempt, archived_at_utc IS NOT NULL AND is_deleted = false, is_deleted AND purge_after_utc IS NOT NULL
            FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)}
            WHERE id = @ItemId AND tenant_id = @TenantId;
            """, connection);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
        await r.ReadAsync(cancellationToken);
        return new RetentionItemStateDto(itemId, r.GetBoolean(0), r.GetBoolean(1), r.GetBoolean(2), r.GetBoolean(3));
    }

    private static async Task CancelPendingAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid repositoryId, Guid tenantId, Guid itemId, Guid? userId, string note, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            UPDATE repository."RetentionApprovals"
            SET "Status" = 'cancelled', "DecisionNote" = @Note, "DecidedBy" = @UserId, "DecidedAtUtc" = now()
            WHERE "RepositoryId" = @RepositoryId AND "ItemId" = @ItemId AND "TenantId" = @TenantId AND "Status" IN ('pending', 'approved');
            """, connection, tx);
        cmd.Parameters.AddWithValue("@Note", note);
        cmd.Parameters.Add(new NpgsqlParameter("@UserId", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static Task AuditAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tenantId, Guid repositoryId, Guid itemId, string? fileName,
        string eventName, Guid? userId, object? details, CancellationToken cancellationToken) =>
        RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, eventName, userId, ItemId: itemId, ItemName: fileName, Details: details), cancellationToken);

    private async Task<(RepositoryDetailDto Repository, NpgsqlConnection Connection)> OpenFolderAsync(
        Guid repositoryId, Guid tenantId, CancellationToken cancellationToken)
    {
        var repository = await _loadRepository(repositoryId, tenantId, cancellationToken)
            ?? throw new InvalidOperationException("Repository not found.");
        if (!RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            throw new InvalidOperationException("Repository items table not found.");
        var connection = await OpenAsync(cancellationToken);
        if (!await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken))
        {
            await connection.DisposeAsync();
            throw new InvalidOperationException("Repository items table not found.");
        }

        return (repository, connection);
    }

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);
        return connection;
    }
}
