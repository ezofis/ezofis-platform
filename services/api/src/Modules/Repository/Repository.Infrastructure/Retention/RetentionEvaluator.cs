using Npgsql;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>One document a rule claimed today.</summary>
internal sealed record RetentionMatch(
    Guid ItemId,
    string? FileName,
    Guid? OwnerUserId,
    bool LegalHold,
    RetentionRule Rule,
    DateOnly? TriggerDate,
    int AgeDays);

internal sealed record RetentionEvaluation(int Total, IReadOnlyList<RetentionMatch> Matches, IReadOnlyList<string> Warnings);

/// <summary>
/// Runs the retention query for one folder. Used by both the preview and the daily sweep, so the two
/// can never disagree about which documents a rule matches.
/// </summary>
internal static class RetentionEvaluator
{
    public static async Task<RetentionEvaluation> EvaluateAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        RepositoryDetailDto repository,
        IReadOnlyList<RetentionRule> rules,
        DateOnly today,
        int limit,
        IReadOnlyCollection<Guid>? excludeItemIds = null,
        int? onlyRuleIndex = null,
        CancellationToken cancellationToken = default)
    {
        if (rules.Count == 0 || !RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            return new RetentionEvaluation(0, Array.Empty<RetentionMatch>(), Array.Empty<string>());

        await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);
        if (!await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken))
            return new RetentionEvaluation(0, Array.Empty<RetentionMatch>(), Array.Empty<string>()); // nothing uploaded yet

        var columnTypes = await LoadColumnTypesAsync(connection, repository.ItemsTableName, cancellationToken);
        var workflowStatuses = await LoadWorkflowStatusesAsync(connection, tenantId, repository, columnTypes, rules, cancellationToken);
        var built = RetentionSqlBuilder.Build(tenantId, repository, columnTypes, rules, today, limit, workflowStatuses, excludeItemIds, onlyRuleIndex);

        var matches = new List<RetentionMatch>();
        var total = 0;
        await using var cmd = new NpgsqlCommand(built.Sql, connection) { CommandTimeout = 120 };
        cmd.Parameters.AddRange(built.Parameters.ToArray());
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var rule = rules[reader.GetInt32(4)];
            DateOnly? trigger = reader.IsDBNull(5) ? null : DateOnly.FromDateTime(reader.GetDateTime(5));
            total = (int)reader.GetInt64(6);
            matches.Add(new RetentionMatch(
                reader.GetGuid(0),
                reader.IsDBNull(1) ? null : reader.GetString(1),
                reader.IsDBNull(2) ? null : reader.GetGuid(2),
                reader.GetBoolean(3),
                rule,
                trigger,
                trigger.HasValue ? today.DayNumber - trigger.Value.DayNumber : 0));
        }

        return new RetentionEvaluation(total, matches, built.Warnings);
    }

    internal static async Task<Dictionary<string, string>> LoadColumnTypesAsync(
        NpgsqlConnection connection, string itemsTable, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT column_name, data_type FROM information_schema.columns
            WHERE table_schema = 'repository' AND table_name = @TableName;
            """;
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableName", itemsTable);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            map[reader.GetString(0)] = reader.GetString(1);
        return map;
    }

    /// <summary>The Status users see comes from the workflow when the document has one; load it only when a rule tests Status.</summary>
    private static async Task<IReadOnlyDictionary<Guid, string>> LoadWorkflowStatusesAsync(
        NpgsqlConnection connection,
        Guid tenantId,
        RepositoryDetailDto repository,
        IReadOnlyDictionary<string, string> columnTypes,
        IReadOnlyList<RetentionRule> rules,
        CancellationToken cancellationToken)
    {
        var testsStatus = rules.Any(r => r.Conditions.Any(c => c.Field == RetentionSourceKeys.Status));
        if (!testsStatus || !columnTypes.ContainsKey("workflow_instance_id"))
            return new Dictionary<Guid, string>();

        var ids = new List<Guid>();
        var sql = $"""
            SELECT DISTINCT workflow_instance_id FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)}
            WHERE repository_id = @RepositoryId AND tenant_id = @TenantId AND is_deleted = false AND workflow_instance_id IS NOT NULL;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection))
        {
            cmd.Parameters.AddWithValue("@RepositoryId", repository.Id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                ids.Add(reader.GetGuid(0));
        }

        if (ids.Count == 0)
            return new Dictionary<Guid, string>();
        return await RepositoryItemWorkflowStatusEnricher.GetDisplayStatusMapAsync(connection, ids, cancellationToken);
    }

    /// <summary>What would happen to a matched document on the next run.</summary>
    public static string OutcomeOf(RetentionMatch match) =>
        match.Rule.Action == RetentionActions.NoAction ? RetentionOutcomes.NoAction
        : match.LegalHold ? RetentionOutcomes.Held
        : match.Rule.NeedsApproval ? RetentionOutcomes.NeedsApproval
        : RetentionOutcomes.WouldApply;
}
