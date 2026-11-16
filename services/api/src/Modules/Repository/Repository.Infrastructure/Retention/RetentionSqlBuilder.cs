using System.Text;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>A policy as the evaluator sees it: its place in the run order plus the saved settings.</summary>
internal sealed record RetentionRule(
    Guid PolicyId,
    string Name,
    string TriggerSource,
    int DurationValue,
    string DurationUnit,
    string Action,
    string MatchType,
    IReadOnlyList<RetentionConditionDto> Conditions,
    bool RequireApproval,
    bool NotifyOwner = false)
{
    public static RetentionRule From(RetentionPolicyDto p) => new(
        p.Id, p.Name, p.TriggerSource, p.DurationValue, p.DurationUnit, p.Action, p.MatchType, p.Conditions, p.RequireApproval, p.NotifyOwner);

    public int ThresholdDays => RetentionDurationUnits.ToDays(DurationValue, DurationUnit);

    /// <summary>Permanent delete always needs approval; No Action never does (it changes nothing).</summary>
    public bool NeedsApproval => Action switch
    {
        RetentionActions.NoAction => false,
        RetentionActions.PermanentDelete => true,
        _ => RequireApproval
    };
}

internal sealed record RetentionSql(string Sql, IReadOnlyList<NpgsqlParameter> Parameters, IReadOnlyList<string> Warnings);

/// <summary>
/// Builds the one query that answers "which documents of this folder does each rule match today".
/// Rules are tested in run order inside a CASE, so a document is claimed by the FIRST rule that
/// matches it (a No Action rule claims it too, which shields it from the rules below; decision D4).
/// Pure: no I/O. Every value is a parameter; every column name comes from the table's own column list.
/// </summary>
internal static class RetentionSqlBuilder
{
    public const int MaxLimit = 500;

    /// <param name="columnTypes">Physical column name → Postgres data_type of the items table.</param>
    /// <param name="workflowStatuses">Workflow instance id → display status (what users see as Status).</param>
    public static RetentionSql Build(
        Guid tenantId,
        RepositoryDetailDto repository,
        IReadOnlyDictionary<string, string> columnTypes,
        IReadOnlyList<RetentionRule> rules,
        DateOnly today,
        int limit,
        IReadOnlyDictionary<Guid, string>? workflowStatuses = null,
        IReadOnlyCollection<Guid>? excludeItemIds = null,
        int? onlyRuleIndex = null)
    {
        if (!RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
            throw new InvalidOperationException("Invalid repository items table name.");

        var parameters = new List<NpgsqlParameter>
        {
            new("@RepositoryId", repository.Id),
            new("@TenantId", tenantId),
            new("@Limit", Math.Clamp(limit, 1, MaxLimit)),
        };
        var warnings = new List<string>();
        var ctx = new BuildContext(parameters, columnTypes, repository, warnings);

        var hasWorkflow = columnTypes.ContainsKey("workflow_instance_id");
        var statuses = workflowStatuses ?? new Dictionary<Guid, string>();
        parameters.Add(new NpgsqlParameter("@WfIds", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = statuses.Keys.ToArray() });
        parameters.Add(new NpgsqlParameter("@WfStatuses", NpgsqlDbType.Array | NpgsqlDbType.Text) { Value = statuses.Values.ToArray() });
        ctx.StatusExpr = hasWorkflow
            ? "COALESCE(NULLIF(TRIM(ws.display_status), ''), TRIM(i.status))"
            : "TRIM(i.status)";

        var matchCases = new StringBuilder();
        var dateCases = new StringBuilder();
        var anyRule = new List<string>();
        for (var index = 0; index < rules.Count; index++)
        {
            var rule = rules[index];
            var predicate = BuildRulePredicate(ctx, rule, index, out var triggerExpr);
            matchCases.Append($" WHEN {predicate} THEN {index}");
            dateCases.Append($" WHEN {index} THEN {triggerExpr}");
            anyRule.Add($"({predicate})");
        }

        var table = RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName);
        var where = new List<string>
        {
            "i.repository_id = @RepositoryId",
            "i.tenant_id = @TenantId",
            "i.is_deleted = false",
            "i.archived_at_utc IS NULL",
            "i.retention_exempt = false",
            """NOT EXISTS (SELECT 1 FROM repository."RetentionApprovals" a WHERE a."RepositoryId" = i.repository_id AND a."ItemId" = i.id AND a."Status" = 'pending')""",
            rules.Count == 0 ? "false" : "(" + string.Join(" OR ", anyRule) + ")",
        };
        if (excludeItemIds is { Count: > 0 })
        {
            parameters.Add(new NpgsqlParameter("@ExcludeIds", NpgsqlDbType.Array | NpgsqlDbType.Uuid) { Value = excludeItemIds.ToArray() });
            where.Add("NOT (i.id = ANY(@ExcludeIds))");
        }

        var join = hasWorkflow
            ? "LEFT JOIN unnest(@WfIds::uuid[], @WfStatuses::text[]) AS ws(instance_id, display_status) ON ws.instance_id = i.workflow_instance_id"
            : string.Empty;

        var sql = $"""
            SELECT m.id, m.file_name, m.created_by, m.legal_hold, m.policy_idx,
                   CASE m.policy_idx{dateCases} END AS trigger_date,
                   COUNT(*) OVER () AS total
            FROM (
                SELECT i.id, i.file_name, i.created_by, i.legal_hold, i.created_at_utc, i.modified_at_utc,
                       {(columnTypes.ContainsKey("file_path") ? "i.file_path" : "NULL::text")} AS file_path,
                       CASE{(rules.Count == 0 ? " WHEN false THEN -1" : matchCases.ToString())} END AS policy_idx
                       {ctx.CarryColumns()}
                FROM {table} i
                {join}
                WHERE {string.Join("\n  AND ", where)}
            ) m
            {(onlyRuleIndex.HasValue ? "WHERE m.policy_idx = @OnlyRule" : string.Empty)}
            ORDER BY m.policy_idx, m.id
            LIMIT @Limit;
            """;

        if (onlyRuleIndex.HasValue)
            parameters.Add(new NpgsqlParameter("@OnlyRule", onlyRuleIndex.Value));

        // Cutoffs: a document matches when its trigger date is strictly before today - N days ("older than N").
        for (var index = 0; index < rules.Count; index++)
            parameters.Add(new NpgsqlParameter($"@Cutoff{index}", NpgsqlDbType.Date) { Value = today.AddDays(-rules[index].ThresholdDays) });

        return new RetentionSql(sql, parameters, warnings);
    }

    private sealed class BuildContext(
        List<NpgsqlParameter> parameters,
        IReadOnlyDictionary<string, string> columnTypes,
        RepositoryDetailDto repository,
        List<string> warnings)
    {
        private readonly Dictionary<string, string> _carry = new(StringComparer.Ordinal);
        private int _next;

        public List<NpgsqlParameter> Parameters { get; } = parameters;
        public IReadOnlyDictionary<string, string> ColumnTypes { get; } = columnTypes;
        public RepositoryDetailDto Repository { get; } = repository;
        public List<string> Warnings { get; } = warnings;
        public string StatusExpr { get; set; } = "TRIM(i.status)";

        public string Param(object value, NpgsqlDbType type)
        {
            var name = $"@P{_next++}";
            Parameters.Add(new NpgsqlParameter(name, type) { Value = value });
            return name;
        }

        /// <summary>Trigger dates are computed in the inner query and carried out so the outer CASE can read them.</summary>
        public string Carry(string expr)
        {
            if (!_carry.TryGetValue(expr, out var alias))
            {
                alias = $"t{_carry.Count}";
                _carry[expr] = alias;
            }

            return alias;
        }

        public string CarryColumns() =>
            string.Concat(_carry.Select(kv => $", {kv.Key} AS {kv.Value}"));
    }

    private static string BuildRulePredicate(BuildContext ctx, RetentionRule rule, int index, out string triggerOuterExpr)
    {
        var trigger = TriggerExpression(ctx, rule);
        if (trigger == null)
        {
            ctx.Warnings.Add($"Policy \"{rule.Name}\": its trigger date field no longer exists in this folder, so it matches nothing.");
            triggerOuterExpr = "NULL::date";
            return "false";
        }

        triggerOuterExpr = "m." + ctx.Carry(trigger);
        var parts = new List<string> { $"({trigger}) < @Cutoff{index}" };

        var conditions = rule.Conditions
            .Where(c => !string.IsNullOrWhiteSpace(c.Field) && !string.IsNullOrWhiteSpace(c.Value))
            .Select(c => ConditionExpression(ctx, rule, c))
            .ToList();
        if (conditions.Count > 0)
        {
            var joiner = rule.MatchType == RetentionMatchTypes.Any ? " OR " : " AND ";
            parts.Add("(" + string.Join(joiner, conditions) + ")");
        }

        return "(" + string.Join(" AND ", parts) + ")";
    }

    /// <summary>The trigger as a SQL <c>date</c> (UTC), or null when the source no longer exists.</summary>
    private static string? TriggerExpression(BuildContext ctx, RetentionRule rule)
    {
        switch (rule.TriggerSource)
        {
            case RetentionSourceKeys.Uploaded:
                return "(i.created_at_utc AT TIME ZONE 'UTC')::date";
            case RetentionSourceKeys.LastActivity:
                return """
                    (GREATEST(i.created_at_utc, COALESCE(i.modified_at_utc, i.created_at_utc),
                        (SELECT MAX(te."CreatedAtUtc") FROM repository."ItemTimelineEvents" te
                         WHERE te."ItemId" = i.id AND te."RepositoryId" = i.repository_id AND te."IsDeleted" = false)) AT TIME ZONE 'UTC')::date
                    """;
        }

        if (!RetentionSourceKeys.TryParseField(rule.TriggerSource, out var fieldId))
            return null;
        var column = ResolveFieldColumn(ctx, fieldId);
        return column == null ? null : AsDate(column.Value.Ref, column.Value.Type);
    }

    private static string ConditionExpression(BuildContext ctx, RetentionRule rule, RetentionConditionDto condition)
    {
        var op = condition.Op.Trim().ToLowerInvariant();
        var value = condition.Value.Trim();

        switch (condition.Field)
        {
            case RetentionSourceKeys.Status:
                return TextCompare(ctx, ctx.StatusExpr, op, value);
            case RetentionSourceKeys.FileType:
                return ctx.ColumnTypes.ContainsKey("file_type") ? TextCompare(ctx, "TRIM(i.file_type)", op, value) : "false";
            case RetentionSourceKeys.Owner:
                if (!Guid.TryParse(value, out var userId))
                    return "false";
                var p = ctx.Param(userId, NpgsqlDbType.Uuid);
                return op == RetentionOperators.NotEquals ? $"(i.created_by IS DISTINCT FROM {p})" : $"(i.created_by = {p})";
        }

        if (!RetentionSourceKeys.TryParseField(condition.Field, out var fieldId))
            return "false";
        var field = ctx.Repository.Fields.FirstOrDefault(f => f.Id == fieldId);
        var column = ResolveFieldColumn(ctx, fieldId);
        if (field == null || column == null)
        {
            ctx.Warnings.Add($"Policy \"{rule.Name}\": a condition field no longer exists in this folder, so that condition never matches.");
            return "false";
        }

        return RetentionPolicyValidator.DataTypeOf(field) switch
        {
            "date" when DateOnly.TryParseExact(value, "yyyy-MM-dd", out var d) =>
                OrderedCompare(AsDate(column.Value.Ref, column.Value.Type), op, ctx.Param(d, NpgsqlDbType.Date)),
            "number" when decimal.TryParse(value, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var n) =>
                OrderedCompare(AsNumber(column.Value.Ref, column.Value.Type), op, ctx.Param(n, NpgsqlDbType.Numeric)),
            "text" => TextCompare(ctx, $"TRIM(CAST({column.Value.Ref} AS text))", op, value),
            _ => "false"
        };
    }

    private static (string Ref, string Type)? ResolveFieldColumn(BuildContext ctx, Guid fieldId)
    {
        var field = ctx.Repository.Fields.FirstOrDefault(f => f.Id == fieldId);
        if (field == null)
            return null;
        foreach (var candidate in new[] { field.SqlColumnName, RepositoryFieldAliases.Canonicalize(field.Name) })
        {
            if (string.IsNullOrWhiteSpace(candidate))
                continue;
            var match = ctx.ColumnTypes.Keys.FirstOrDefault(k => string.Equals(k, candidate, StringComparison.OrdinalIgnoreCase));
            if (match != null)
                return ("i." + RepositorySqlHelper.PhysicalColumnRef(match), ctx.ColumnTypes[match]);
        }

        return null;
    }

    private static string TextCompare(BuildContext ctx, string expr, string op, string value) => op switch
    {
        RetentionOperators.NotEquals => $"(lower({expr}) IS DISTINCT FROM lower({ctx.Param(value, NpgsqlDbType.Text)}))",
        RetentionOperators.Contains => $"({expr} ILIKE {ctx.Param("%" + EscapeLike(value) + "%", NpgsqlDbType.Text)} ESCAPE '\\')",
        RetentionOperators.EqualsOp => $"(lower({expr}) = lower({ctx.Param(value, NpgsqlDbType.Text)}))",
        _ => "false"
    };

    private static string OrderedCompare(string expr, string op, string param) => op switch
    {
        RetentionOperators.EqualsOp => $"({expr} = {param})",
        RetentionOperators.NotEquals => $"({expr} IS DISTINCT FROM {param})",
        RetentionOperators.GreaterThan => $"({expr} > {param})",
        RetentionOperators.LessThan => $"({expr} < {param})",
        _ => "false"
    };

    /// <summary>Date columns are used as they are; text columns only when they hold an ISO date (no cast errors).</summary>
    internal static string AsDate(string columnRef, string dataType) => dataType switch
    {
        "date" => columnRef,
        "timestamp with time zone" => $"({columnRef} AT TIME ZONE 'UTC')::date",
        "timestamp without time zone" => $"{columnRef}::date",
        _ => $"(CASE WHEN CAST({columnRef} AS text) ~ '^\\d{{4}}-\\d{{2}}-\\d{{2}}' THEN substring(CAST({columnRef} AS text), 1, 10)::date END)"
    };

    internal static string AsNumber(string columnRef, string dataType) => dataType switch
    {
        "numeric" or "integer" or "bigint" or "smallint" or "double precision" or "real" => $"{columnRef}::numeric",
        _ => $"(CASE WHEN TRIM(CAST({columnRef} AS text)) ~ '^-?\\d+(\\.\\d+)?$' THEN TRIM(CAST({columnRef} AS text))::numeric END)"
    };

    internal static string EscapeLike(string value) =>
        value.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");
}
