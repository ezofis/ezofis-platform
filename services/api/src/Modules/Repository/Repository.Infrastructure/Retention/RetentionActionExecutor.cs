using Npgsql;
using NpgsqlTypes;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>Counts for one folder in one run (also the run summary).</summary>
internal sealed class RetentionApplyCounts
{
    public int Hidden { get; set; }
    public int Trashed { get; set; }
    public int Queued { get; set; }
    public int Held { get; set; }
    public int NoAction { get; set; }
    public int DryRunMatches { get; set; }
    /// <summary>Changed by someone else between matching and acting (guarded update touched no row).</summary>
    public int Skipped { get; set; }

    public void Add(RetentionApplyCounts other)
    {
        Hidden += other.Hidden; Trashed += other.Trashed; Queued += other.Queued; Held += other.Held;
        NoAction += other.NoAction; DryRunMatches += other.DryRunMatches; Skipped += other.Skipped;
    }
}

/// <summary>A document an action was applied to, for the owner digest.</summary>
internal sealed record RetentionAppliedItem(Guid ItemId, string? FileName, Guid? OwnerUserId, Guid PolicyId, string PolicyName, string Action);

internal sealed record RetentionRunContext(Guid? RunId, bool DryRun, DateTimeOffset Now, int TrashDays, Guid? ActorUserId = null);

/// <summary>
/// Carries out retention actions. Every change is ONE guarded UPDATE that repeats the matching rules
/// (not deleted, not hidden, not on hold, not exempt), so a document that changed since it was matched,
/// or a second API instance doing the same work, is never acted on twice. Each change writes its audit row
/// in the same transaction.
/// </summary>
internal static class RetentionActionExecutor
{
    public static async Task<(RetentionApplyCounts Counts, IReadOnlyList<RetentionAppliedItem> Applied)> ApplyMatchesAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        RepositoryDetailDto repository,
        IReadOnlyList<RetentionMatch> matches,
        RetentionRunContext run,
        CancellationToken cancellationToken)
    {
        var counts = new RetentionApplyCounts();
        var applied = new List<RetentionAppliedItem>();
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);

        foreach (var match in matches)
        {
            var rule = match.Rule;
            var outcome = RetentionEvaluator.OutcomeOf(match);
            if (outcome == RetentionOutcomes.NoAction)
            {
                counts.NoAction++; // confirmed: no change, no approval, no history entry
                continue;
            }

            if (run.DryRun)
            {
                counts.DryRunMatches++;
                await AuditAsync(connection, tx, tenantId, repository.Id, match, RetentionAuditEvents.DryRunMatch, run,
                    new { outcome, triggerDate = match.TriggerDate, ageDays = match.AgeDays }, cancellationToken);
                continue;
            }

            if (outcome == RetentionOutcomes.Held)
            {
                counts.Held++;
                if (!await AlreadyLoggedAsync(connection, tx, tenantId, match.ItemId, rule.PolicyId, RetentionAuditEvents.SkippedHold, cancellationToken))
                    await AuditAsync(connection, tx, tenantId, repository.Id, match, RetentionAuditEvents.SkippedHold, run,
                        new { triggerDate = match.TriggerDate, ageDays = match.AgeDays }, cancellationToken);
                continue;
            }

            if (outcome == RetentionOutcomes.NeedsApproval)
            {
                if (await QueueAsync(connection, tx, tenantId, repository.Id, match, run, cancellationToken))
                {
                    counts.Queued++;
                    await AuditAsync(connection, tx, tenantId, repository.Id, match, RetentionAuditEvents.Queued, run,
                        new { triggerDate = match.TriggerDate, ageDays = match.AgeDays }, cancellationToken);
                }
                else
                {
                    counts.Skipped++;
                }

                continue;
            }

            var done = rule.Action switch
            {
                RetentionActions.Archive => await HideAsync(connection, tx, repository.ItemsTableName, tenantId, repository.Id, match.ItemId, run, cancellationToken),
                RetentionActions.SoftDelete => await TrashAsync(connection, tx, repository.ItemsTableName, tenantId, repository.Id, match.ItemId,
                    run.Now.AddDays(run.TrashDays), run, cancellationToken),
                _ => false // permanent delete never runs without approval
            };
            if (!done)
            {
                counts.Skipped++;
                continue;
            }

            if (rule.Action == RetentionActions.Archive) counts.Hidden++; else counts.Trashed++;
            await AuditAsync(connection, tx, tenantId, repository.Id, match,
                rule.Action == RetentionActions.Archive ? RetentionAuditEvents.Hidden : RetentionAuditEvents.Trashed, run,
                new { triggerDate = match.TriggerDate, ageDays = match.AgeDays, purgeAfterUtc = rule.Action == RetentionActions.SoftDelete ? run.Now.AddDays(run.TrashDays) : (DateTimeOffset?)null },
                cancellationToken);
            applied.Add(new RetentionAppliedItem(match.ItemId, match.FileName, match.OwnerUserId, rule.PolicyId, rule.Name, rule.Action));
        }

        await tx.CommitAsync(cancellationToken);
        return (counts, applied);
    }

    /// <summary>Hide: the document stays where it is but leaves lists and search.</summary>
    public static async Task<bool> HideAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, string itemsTable, Guid tenantId, Guid repositoryId, Guid itemId,
        RetentionRunContext run, CancellationToken cancellationToken)
    {
        var sql = $"""
            UPDATE {RepositorySqlHelper.QualifiedItemsTable(itemsTable)}
            SET archived_at_utc = @Now, modified_at_utc = @Now, modified_by = COALESCE(@Actor, modified_by)
            WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId
              AND is_deleted = false AND archived_at_utc IS NULL AND legal_hold = false;
            """;
        return await ExecGuardedAsync(connection, tx, sql, tenantId, repositoryId, itemId, run, null, cancellationToken);
    }

    /// <summary>Bin: soft delete plus the date it becomes due for purge. <paramref name="purgeAfter"/> = now for an approved permanent delete.</summary>
    public static async Task<bool> TrashAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, string itemsTable, Guid tenantId, Guid repositoryId, Guid itemId,
        DateTimeOffset purgeAfter, RetentionRunContext run, CancellationToken cancellationToken)
    {
        var sql = $"""
            UPDATE {RepositorySqlHelper.QualifiedItemsTable(itemsTable)}
            SET is_deleted = true, deleted_at_utc = @Now, purge_after_utc = @PurgeAfter,
                modified_at_utc = @Now, modified_by = COALESCE(@Actor, modified_by)
            WHERE id = @ItemId AND tenant_id = @TenantId AND repository_id = @RepositoryId
              AND is_deleted = false AND archived_at_utc IS NULL AND legal_hold = false;
            """;
        return await ExecGuardedAsync(connection, tx, sql, tenantId, repositoryId, itemId, run, purgeAfter, cancellationToken);
    }

    private static async Task<bool> ExecGuardedAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, string sql, Guid tenantId, Guid repositoryId, Guid itemId,
        RetentionRunContext run, DateTimeOffset? purgeAfter, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.AddWithValue("@Now", run.Now);
        cmd.Parameters.Add(new NpgsqlParameter("@Actor", NpgsqlDbType.Uuid) { Value = (object?)run.ActorUserId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        if (purgeAfter.HasValue)
            cmd.Parameters.AddWithValue("@PurgeAfter", purgeAfter.Value);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    private static async Task<bool> QueueAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tenantId, Guid repositoryId, RetentionMatch match,
        RetentionRunContext run, CancellationToken cancellationToken)
    {
        const string sql = """
            INSERT INTO repository."RetentionApprovals"
                ("Id", "TenantId", "RepositoryId", "ItemId", "ItemName", "PolicyId", "PolicyName", "Action", "Status", "RunId", "RequestedAtUtc")
            VALUES (@Id, @TenantId, @RepositoryId, @ItemId, @ItemName, @PolicyId, @PolicyName, @Action, 'pending', @RunId, @Now)
            ON CONFLICT ("RepositoryId", "ItemId") WHERE "Status" = 'pending' DO NOTHING;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.AddWithValue("@Id", Guid.NewGuid());
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@ItemId", match.ItemId);
        cmd.Parameters.AddWithValue("@ItemName", (object?)match.FileName ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@PolicyId", match.Rule.PolicyId);
        cmd.Parameters.AddWithValue("@PolicyName", match.Rule.Name);
        cmd.Parameters.AddWithValue("@Action", match.Rule.Action);
        cmd.Parameters.Add(new NpgsqlParameter("@RunId", NpgsqlDbType.Uuid) { Value = (object?)run.RunId ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Now", run.Now);
        return await cmd.ExecuteNonQueryAsync(cancellationToken) == 1;
    }

    private static async Task<bool> AlreadyLoggedAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tenantId, Guid itemId, Guid policyId, string eventName, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM repository."RetentionAudit"
            WHERE "TenantId" = @TenantId AND "ItemId" = @ItemId AND "PolicyId" = @PolicyId AND "Event" = @Event AND "DryRun" = false
            LIMIT 1;
            """, connection, tx);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@ItemId", itemId);
        cmd.Parameters.AddWithValue("@PolicyId", policyId);
        cmd.Parameters.AddWithValue("@Event", eventName);
        return await cmd.ExecuteScalarAsync(cancellationToken) != null;
    }

    private static Task AuditAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid tenantId, Guid repositoryId, RetentionMatch match, string eventName,
        RetentionRunContext run, object details, CancellationToken cancellationToken) =>
        RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, eventName, run.ActorUserId,
            ItemId: match.ItemId, ItemName: match.FileName, PolicyId: match.Rule.PolicyId, PolicyName: match.Rule.Name,
            RunId: run.RunId, DryRun: run.DryRun, Details: details), cancellationToken);
}
