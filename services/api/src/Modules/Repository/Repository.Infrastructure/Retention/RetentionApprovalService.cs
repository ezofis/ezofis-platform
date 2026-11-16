using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// The admin approval queue. Approve carries out the action straight away (hide or bin); an approved
/// permanent delete goes to the bin due for purge at once, and the daily purge removes it (decision D2).
/// Reject leaves the document alone and exempts it from retention from then on.
/// </summary>
public sealed class RetentionApprovalService : IRetentionApprovalService
{
    private readonly Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> _loadRepository;
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly TimeProvider _clock;

    public RetentionApprovalService(IStaticRepositoryProvisioner provisioner, ITenantConnectionProvider connectionProvider, TimeProvider clock)
        : this(provisioner.GetRepositoryAsync, connectionProvider, clock)
    {
    }

    internal RetentionApprovalService(
        Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> loadRepository,
        ITenantConnectionProvider connectionProvider,
        TimeProvider clock)
    {
        _loadRepository = loadRepository;
        _connectionProvider = connectionProvider;
        _clock = clock;
    }

    public async Task<IReadOnlyList<RetentionApprovalDto>> ListAsync(
        Guid tenantId, string? status, Guid? repositoryId, CancellationToken cancellationToken = default)
    {
        await using var connection = await OpenAsync(cancellationToken);
        const string sql = """
            SELECT a."Id", a."RepositoryId", r."Name", a."ItemId", a."ItemName", a."PolicyId", a."PolicyName", a."Action",
                   a."Status", a."RequestedAtUtc", a."DecidedBy", a."DecidedAtUtc", a."DecisionNote"
            FROM repository."RetentionApprovals" a
            LEFT JOIN repository."Repositories" r ON r."Id" = a."RepositoryId"
            WHERE a."TenantId" = @TenantId
              AND (@Status IS NULL OR a."Status" = @Status)
              AND (@RepositoryId IS NULL OR a."RepositoryId" = @RepositoryId)
            ORDER BY a."RequestedAtUtc", a."Id"
            LIMIT 1000;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.Add(new NpgsqlParameter("@Status", NpgsqlDbType.Varchar) { Value = string.IsNullOrWhiteSpace(status) ? DBNull.Value : status.Trim().ToLowerInvariant() });
        cmd.Parameters.Add(new NpgsqlParameter("@RepositoryId", NpgsqlDbType.Uuid) { Value = (object?)repositoryId ?? DBNull.Value });

        var list = new List<RetentionApprovalDto>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            list.Add(Read(reader));
        return list;
    }

    public Task<RetentionDecisionResult?> ApproveAsync(Guid tenantId, Guid approvalId, Guid? userId, string? note, CancellationToken cancellationToken = default) =>
        DecideAsync(tenantId, approvalId, approve: true, userId, note, cancellationToken);

    public Task<RetentionDecisionResult?> RejectAsync(Guid tenantId, Guid approvalId, Guid? userId, string? note, CancellationToken cancellationToken = default) =>
        DecideAsync(tenantId, approvalId, approve: false, userId, note, cancellationToken);

    private async Task<RetentionDecisionResult?> DecideAsync(
        Guid tenantId, Guid approvalId, bool approve, Guid? userId, string? note, CancellationToken cancellationToken)
    {
        await using var connection = await OpenAsync(cancellationToken);
        RetentionApprovalDto? approval;

        // Read without a lock first, to know the folder (and add its columns outside the transaction).
        await using (var peek = new NpgsqlCommand("""SELECT "RepositoryId" FROM repository."RetentionApprovals" WHERE "Id" = @Id AND "TenantId" = @TenantId;""", connection))
        {
            peek.Parameters.AddWithValue("@Id", approvalId);
            peek.Parameters.AddWithValue("@TenantId", tenantId);
            if (await peek.ExecuteScalarAsync(cancellationToken) is not Guid repoId)
                return null;
            var repository = await _loadRepository(repoId, tenantId, cancellationToken);
            if (repository != null)
                await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken);
        }

        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await using (var load = new NpgsqlCommand("""
            SELECT a."Id", a."RepositoryId", NULL::text, a."ItemId", a."ItemName", a."PolicyId", a."PolicyName", a."Action",
                   a."Status", a."RequestedAtUtc", a."DecidedBy", a."DecidedAtUtc", a."DecisionNote"
            FROM repository."RetentionApprovals" a
            WHERE a."Id" = @Id AND a."TenantId" = @TenantId
            FOR UPDATE;
            """, connection, tx))
        {
            load.Parameters.AddWithValue("@Id", approvalId);
            load.Parameters.AddWithValue("@TenantId", tenantId);
            await using var reader = await load.ExecuteReaderAsync(cancellationToken);
            approval = await reader.ReadAsync(cancellationToken) ? Read(reader) : null;
        }

        if (approval == null)
            return null;
        if (approval.Status != RetentionApprovalStatuses.Pending)
            return new RetentionDecisionResult(approvalId, approval.Status, "This request was already decided.");

        var repo = await _loadRepository(approval.RepositoryId, tenantId, cancellationToken);
        var now = _clock.GetUtcNow();
        var run = new RetentionRunContext(null, false, now, 0, userId);

        string outcome;
        string? message = null;
        if (!approve)
        {
            if (repo != null)
                await SetExemptAsync(connection, tx, repo.ItemsTableName, tenantId, approval, cancellationToken);
            outcome = RetentionApprovalStatuses.Rejected;
            await AuditAsync(connection, tx, tenantId, approval, RetentionAuditEvents.Rejected, userId, new { note }, cancellationToken);
        }
        else if (repo == null)
        {
            outcome = RetentionApprovalStatuses.Cancelled;
            message = "The folder no longer exists.";
        }
        else
        {
            var done = approval.Action switch
            {
                RetentionActions.Archive => await RetentionActionExecutor.HideAsync(connection, tx, repo.ItemsTableName, tenantId, repo.Id, approval.ItemId, run, cancellationToken),
                RetentionActions.SoftDelete => await RetentionActionExecutor.TrashAsync(connection, tx, repo.ItemsTableName, tenantId, repo.Id, approval.ItemId,
                    now.AddDays(RetentionDefaults.TrashDays), run, cancellationToken),
                RetentionActions.PermanentDelete => await RetentionActionExecutor.TrashAsync(connection, tx, repo.ItemsTableName, tenantId, repo.Id, approval.ItemId,
                    now, run, cancellationToken),
                _ => false
            };

            if (done)
            {
                outcome = approval.Action == RetentionActions.PermanentDelete ? RetentionApprovalStatuses.Approved : RetentionApprovalStatuses.Done;
                await AuditAsync(connection, tx, tenantId, approval, RetentionAuditEvents.Approved, userId, new { note }, cancellationToken);
                var eventName = approval.Action switch
                {
                    RetentionActions.Archive => RetentionAuditEvents.Hidden,
                    RetentionActions.SoftDelete => RetentionAuditEvents.Trashed,
                    _ => RetentionAuditEvents.PurgeScheduled
                };
                await AuditAsync(connection, tx, tenantId, approval, eventName, userId, null, cancellationToken);
            }
            else
            {
                outcome = RetentionApprovalStatuses.Cancelled;
                message = await ExplainAsync(connection, tx, repo.ItemsTableName, tenantId, approval.ItemId, cancellationToken);
                await AuditAsync(connection, tx, tenantId, approval, RetentionAuditEvents.ApprovalCancelled, userId, new { reason = message }, cancellationToken);
            }
        }

        await using (var update = new NpgsqlCommand("""
            UPDATE repository."RetentionApprovals"
            SET "Status" = @Status, "DecidedBy" = @UserId, "DecidedAtUtc" = @Now, "DecisionNote" = @Note
            WHERE "Id" = @Id;
            """, connection, tx))
        {
            update.Parameters.AddWithValue("@Status", outcome);
            update.Parameters.Add(new NpgsqlParameter("@UserId", NpgsqlDbType.Uuid) { Value = (object?)userId ?? DBNull.Value });
            update.Parameters.AddWithValue("@Now", now);
            update.Parameters.Add(new NpgsqlParameter("@Note", NpgsqlDbType.Text) { Value = (object?)(note?.Trim() is { Length: > 0 } n ? n : message) ?? DBNull.Value });
            update.Parameters.AddWithValue("@Id", approvalId);
            await update.ExecuteNonQueryAsync(cancellationToken);
        }

        await tx.CommitAsync(cancellationToken);
        return new RetentionDecisionResult(approvalId, outcome, message);
    }

    private static async Task SetExemptAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, string itemsTable, Guid tenantId, RetentionApprovalDto approval, CancellationToken cancellationToken)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(itemsTable))
            return;
        await using var cmd = new NpgsqlCommand($"""
            UPDATE {RepositorySqlHelper.QualifiedItemsTable(itemsTable)} SET retention_exempt = true
            WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId;
            """, connection, tx);
        cmd.Parameters.AddWithValue("@ItemId", approval.ItemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", approval.RepositoryId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<string> ExplainAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, string itemsTable, Guid tenantId, Guid itemId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand($"""
            SELECT is_deleted, archived_at_utc IS NOT NULL, legal_hold
            FROM {RepositorySqlHelper.QualifiedItemsTable(itemsTable)} WHERE id = @ItemId AND tenant_id = @TenantId;
            """, connection, tx);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return "The document no longer exists.";
        if (reader.GetBoolean(2))
            return "The document is on legal hold.";
        if (reader.GetBoolean(0))
            return "The document was already deleted.";
        return reader.GetBoolean(1) ? "The document is already archived." : "The document changed since it was queued.";
    }

    private static Task AuditAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tenantId, RetentionApprovalDto approval, string eventName, Guid? userId,
        object? details, CancellationToken cancellationToken) =>
        RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, approval.RepositoryId, eventName, userId, ItemId: approval.ItemId, ItemName: approval.ItemName,
            PolicyId: approval.PolicyId, PolicyName: approval.PolicyName, Details: details), cancellationToken);

    private static RetentionApprovalDto Read(NpgsqlDataReader r) => new(
        r.GetGuid(0), r.GetGuid(1), r.IsDBNull(2) ? null : r.GetString(2), r.GetGuid(3), r.IsDBNull(4) ? null : r.GetString(4),
        r.GetGuid(5), r.IsDBNull(6) ? null : r.GetString(6), r.GetString(7), r.GetString(8), r.GetDateTime(9),
        r.IsDBNull(10) ? null : r.GetGuid(10), r.IsDBNull(11) ? null : r.GetDateTime(11), r.IsDBNull(12) ? null : r.GetString(12));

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

internal static class RetentionDefaults
{
    /// <summary>Days a soft-deleted document stays in the bin before the purge may remove it.</summary>
    public const int TrashDays = 30;
}
