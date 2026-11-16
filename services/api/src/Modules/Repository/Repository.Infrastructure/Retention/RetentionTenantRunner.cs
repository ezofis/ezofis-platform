using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Options;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// One tenant's daily retention run: claim today's run (so a second API instance skips it), sweep every folder
/// that has enabled policies, send owner notices, then purge the bin. A tenant that has never used retention
/// (no retention tables) is skipped and NOT altered.
/// </summary>
internal sealed class RetentionTenantRunner
{
    public const string KindSweep = "sweep";
    public const string KindPurge = "purge";
    public const string KindManual = "manual";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> _loadRepository;
    private readonly RetentionPurgeService _purge;
    private readonly RetentionOptions _options;
    private readonly TimeProvider _clock;
    private readonly string _instance;

    public RetentionTenantRunner(
        Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> loadRepository,
        RetentionPurgeService purge,
        RetentionOptions options,
        TimeProvider clock,
        string? instanceName = null)
    {
        _loadRepository = loadRepository;
        _purge = purge;
        _options = options;
        _clock = clock;
        _instance = instanceName ?? $"{Environment.MachineName}:{Environment.ProcessId}";
    }

    /// <param name="manual">An admin's "run now": not limited to once a day and never purges.</param>
    public async Task<RetentionRunSummary> RunAsync(
        NpgsqlConnection connection, Guid tenantId, bool dryRun, bool manual, CancellationToken cancellationToken)
    {
        var none = Empty(null, "skipped", dryRun);
        if (!await RetentionTablesExistAsync(connection, cancellationToken))
            return none with { Message = "Retention has never been set up for this tenant." };

        var now = _clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        var runId = await ClaimAsync(connection, tenantId, today, manual ? KindManual : KindSweep, dryRun, cancellationToken);
        if (runId == null)
            return none with { Message = "Retention already ran today for this tenant." };

        var counts = new RetentionApplyCounts();
        var warnings = new List<string>();
        int folders = 0, notices = 0;
        var purge = new RetentionPurgeCounts();
        try
        {
            var budget = Math.Max(1, _options.MaxItemsPerTenantPerRun);
            var limitHit = false;
            foreach (var repositoryId in await FoldersWithPoliciesAsync(connection, tenantId, cancellationToken))
            {
                if (budget <= 0)
                {
                    limitHit = true;
                    break;
                }

                var repository = await _loadRepository(repositoryId, tenantId, cancellationToken);
                if (repository == null || !await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken))
                    continue;
                folders++;

                var policies = await RetentionPolicyService.ListAsync(connection, null, repositoryId, tenantId, cancellationToken);
                var rules = policies.Where(p => p.IsEnabled).Select(RetentionRule.From).ToList();
                var notify = rules.Where(r => r.NotifyOwner).Select(r => r.PolicyId).ToHashSet();
                var seen = new HashSet<Guid>();
                var applied = new List<RetentionAppliedItem>();
                var run = new RetentionRunContext(runId, dryRun, now, Math.Max(1, _options.TrashDays));

                while (budget > 0)
                {
                    var evaluation = await RetentionEvaluator.EvaluateAsync(connection, tenantId, repository, rules, today,
                        Math.Min(Math.Max(1, _options.BatchSize), budget), seen, cancellationToken: cancellationToken);
                    foreach (var w in evaluation.Warnings.Where(w => !warnings.Contains(w)))
                        warnings.Add(w);
                    if (evaluation.Matches.Count == 0)
                        break;

                    var (batchCounts, batchApplied) = await RetentionActionExecutor.ApplyMatchesAsync(
                        connection, tenantId, repository, evaluation.Matches, run, cancellationToken);
                    counts.Add(batchCounts);
                    applied.AddRange(batchApplied);
                    foreach (var m in evaluation.Matches)
                        seen.Add(m.ItemId);
                    budget -= evaluation.Matches.Count;
                    if (evaluation.Total <= evaluation.Matches.Count)
                        break;
                    if (budget <= 0)
                        limitHit = true;
                }

                if (!dryRun && applied.Count > 0)
                    notices += (await RetentionOwnerNotifier.NotifyAsync(connection, repository.Name, repository.Id, applied, notify, now, cancellationToken)).Sent;
            }

            if (limitHit)
                warnings.Add($"Stopped after {_options.MaxItemsPerTenantPerRun} documents; the rest wait for the next run.");
            await FinishAsync(connection, runId.Value, "done", Summary(counts, purge, folders, notices), null, cancellationToken);

            // The purge is its own daily run with its own switch, and never runs in practice mode or from "run now".
            if (!manual && !dryRun && _options.PurgeEnabled)
                purge = await PurgeAsync(connection, tenantId, today, now, cancellationToken);

            return new RetentionRunSummary(runId, "done", dryRun, folders, counts.Hidden, counts.Trashed, counts.Queued, counts.Held,
                counts.NoAction, counts.DryRunMatches, counts.Skipped, purge.Purged, purge.Skipped, purge.Failed, notices, warnings);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await FinishAsync(connection, runId.Value, "failed", Summary(counts, purge, folders, notices), ex.Message, CancellationToken.None);
            throw;
        }
    }

    private async Task<RetentionPurgeCounts> PurgeAsync(NpgsqlConnection connection, Guid tenantId, DateOnly today, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var total = new RetentionPurgeCounts();
        var runId = await ClaimAsync(connection, tenantId, today, KindPurge, false, cancellationToken);
        if (runId == null)
            return total;

        try
        {
            foreach (var repositoryId in await AllFoldersAsync(connection, tenantId, cancellationToken))
            {
                var repository = await _loadRepository(repositoryId, tenantId, cancellationToken);
                if (repository == null)
                    continue;
                var c = await _purge.PurgeFolderAsync(connection, tenantId, repository, runId.Value, now, _options.BatchSize, cancellationToken);
                total.Purged += c.Purged;
                total.Skipped += c.Skipped;
                total.Failed += c.Failed;
            }

            await FinishAsync(connection, runId.Value, "done", new { total.Purged, total.Skipped, total.Failed }, null, cancellationToken);
            return total;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await FinishAsync(connection, runId.Value, "failed", new { total.Purged, total.Skipped, total.Failed }, ex.Message, CancellationToken.None);
            throw;
        }
    }

    /// <summary>
    /// Inserts today's run row; a conflict means another instance already ran (or is running). A run left
    /// 'running' longer than StaleRunHours (a crashed instance) is taken over. A manual run may repeat once finished.
    /// </summary>
    private async Task<Guid?> ClaimAsync(NpgsqlConnection connection, Guid tenantId, DateOnly day, string kind, bool dryRun, CancellationToken cancellationToken)
    {
        var id = Guid.NewGuid();
        var retake = kind == KindManual
            ? "r.\"Status\" <> 'running' OR r.\"StartedAtUtc\" < now() - make_interval(hours => @StaleHours)"
            : "r.\"Status\" = 'running' AND r.\"StartedAtUtc\" < now() - make_interval(hours => @StaleHours)";
        var sql = $"""
            INSERT INTO repository."RetentionRuns" AS r ("Id", "TenantId", "RunDate", "Kind", "DryRun", "Status", "ClaimedBy", "StartedAtUtc")
            VALUES (@Id, @TenantId, @Day, @Kind, @DryRun, 'running', @ClaimedBy, now())
            ON CONFLICT ("TenantId", "RunDate", "Kind") DO UPDATE
                SET "Id" = EXCLUDED."Id", "DryRun" = EXCLUDED."DryRun", "Status" = 'running', "ClaimedBy" = EXCLUDED."ClaimedBy",
                    "StartedAtUtc" = now(), "FinishedAtUtc" = NULL, "CountsJson" = NULL, "Error" = NULL
                WHERE {retake}
            RETURNING "Id";
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@Id", id);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Day", day);
        cmd.Parameters.AddWithValue("@Kind", kind);
        cmd.Parameters.AddWithValue("@DryRun", dryRun);
        cmd.Parameters.AddWithValue("@ClaimedBy", _instance.Length > 200 ? _instance[..200] : _instance);
        cmd.Parameters.AddWithValue("@StaleHours", Math.Max(1, _options.StaleRunHours));
        return await cmd.ExecuteScalarAsync(cancellationToken) is Guid claimed ? claimed : null;
    }

    private static async Task FinishAsync(NpgsqlConnection connection, Guid runId, string status, object counts, string? error, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            UPDATE repository."RetentionRuns"
            SET "Status" = @Status, "FinishedAtUtc" = now(), "CountsJson" = @Counts, "Error" = @Error
            WHERE "Id" = @Id;
            """, connection);
        cmd.Parameters.AddWithValue("@Status", status);
        cmd.Parameters.Add(new NpgsqlParameter("@Counts", NpgsqlDbType.Jsonb) { Value = JsonSerializer.Serialize(counts, Json) });
        cmd.Parameters.Add(new NpgsqlParameter("@Error", NpgsqlDbType.Text) { Value = (object?)error ?? DBNull.Value });
        cmd.Parameters.AddWithValue("@Id", runId);
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    internal static async Task<bool> RetentionTablesExistAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT count(*) FROM information_schema.tables
            WHERE table_schema = 'repository' AND table_name IN ('RetentionPolicies', 'RetentionApprovals', 'RetentionAudit', 'RetentionRuns');
            """, connection);
        return Convert.ToInt32(await cmd.ExecuteScalarAsync(cancellationToken)) == 4;
    }

    private static async Task<List<Guid>> FoldersWithPoliciesAsync(NpgsqlConnection connection, Guid tenantId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT DISTINCT "RepositoryId" FROM repository."RetentionPolicies"
            WHERE "TenantId" = @TenantId AND "IsDeleted" = false AND "IsEnabled" = true
            ORDER BY "RepositoryId";
            """, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await ReadGuidsAsync(cmd, cancellationToken);
    }

    /// <summary>Every folder, not only those with policies: a document binned before its policy was deleted must still be purged.</summary>
    private static async Task<List<Guid>> AllFoldersAsync(NpgsqlConnection connection, Guid tenantId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT "Id" FROM repository."Repositories" WHERE "TenantId" = @TenantId ORDER BY "Id";
            """, connection);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await ReadGuidsAsync(cmd, cancellationToken);
    }

    private static async Task<List<Guid>> ReadGuidsAsync(NpgsqlCommand cmd, CancellationToken cancellationToken)
    {
        var list = new List<Guid>();
        await using var r = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await r.ReadAsync(cancellationToken))
            list.Add(r.GetGuid(0));
        return list;
    }

    private static object Summary(RetentionApplyCounts c, RetentionPurgeCounts p, int folders, int notices) => new
    {
        folders, c.Hidden, c.Trashed, c.Queued, c.Held, c.NoAction, c.DryRunMatches, c.Skipped,
        purged = p.Purged, purgeSkipped = p.Skipped, purgeFailed = p.Failed, notices
    };

    private static RetentionRunSummary Empty(Guid? runId, string status, bool dryRun) =>
        new(runId, status, dryRun, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, Array.Empty<string>());
}
