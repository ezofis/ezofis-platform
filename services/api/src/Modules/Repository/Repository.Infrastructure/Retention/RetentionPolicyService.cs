using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// Saves and loads a folder's retention policies (tenant DB, <c>repository."RetentionPolicies"</c>).
/// Policies are ordered by <c>SortOrder</c>: the first enabled policy that matches a document wins.
/// Every change is written to the retention history.
/// </summary>
public sealed class RetentionPolicyService : IRetentionPolicyService
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> _loadRepository;
    private readonly ITenantConnectionProvider _connectionProvider;

    public RetentionPolicyService(IStaticRepositoryProvisioner provisioner, ITenantConnectionProvider connectionProvider)
        : this(provisioner.GetRepositoryAsync, connectionProvider)
    {
    }

    internal RetentionPolicyService(
        Func<Guid, Guid, CancellationToken, Task<RepositoryDetailDto?>> loadRepository,
        ITenantConnectionProvider connectionProvider)
    {
        _loadRepository = loadRepository;
        _connectionProvider = connectionProvider;
    }

    public async Task<IReadOnlyList<RetentionPolicyDto>> ListAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        return await ListAsync(connection, null, repositoryId, tenantId, cancellationToken);
    }

    public async Task<RetentionPolicyDto?> GetAsync(Guid repositoryId, Guid tenantId, Guid policyId, CancellationToken cancellationToken = default)
    {
        await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        return await GetAsync(connection, null, repositoryId, tenantId, policyId, cancellationToken);
    }

    public async Task<RetentionPolicyDto> CreateAsync(
        Guid repositoryId, Guid tenantId, RetentionPolicyUpsertRequest request, Guid? userId, CancellationToken cancellationToken = default)
    {
        var repository = await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        var policy = RetentionPolicyValidator.Validate(request, repository);

        await using var connection = await OpenAsync(cancellationToken);
        await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await LockFolderAsync(connection, tx, repositoryId, cancellationToken);
        await EnsureUniqueNameAsync(connection, tx, repositoryId, tenantId, policy.Name, null, cancellationToken);

        var id = Guid.NewGuid();
        const string sql = """
            INSERT INTO repository."RetentionPolicies"
                ("Id", "TenantId", "RepositoryId", "Name", "Description", "TriggerSource", "DurationValue", "DurationUnit",
                 "Action", "MatchType", "ConditionsJson", "RequireApproval", "NotifyOwner", "IsEnabled", "SortOrder",
                 "AiGenerated", "CreatedBy", "CreatedAtUtc")
            VALUES (@Id, @TenantId, @RepositoryId, @Name, @Description, @TriggerSource, @DurationValue, @DurationUnit,
                    @Action, @MatchType, @ConditionsJson, @RequireApproval, @NotifyOwner, @IsEnabled,
                    COALESCE((SELECT MAX("SortOrder") + 1 FROM repository."RetentionPolicies"
                              WHERE "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false), 0),
                    @AiGenerated, @UserId, now());
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            AddPolicyParameters(cmd, policy);
            cmd.Parameters.AddWithValue("@Id", id);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@UserId", (object?)userId ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, RetentionAuditEvents.PolicyCreated, userId,
            PolicyId: id, PolicyName: policy.Name, Details: policy), cancellationToken);

        var created = await GetAsync(connection, tx, repositoryId, tenantId, id, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return created!;
    }

    public async Task<RetentionPolicyDto?> UpdateAsync(
        Guid repositoryId, Guid tenantId, Guid policyId, RetentionPolicyUpsertRequest request, Guid? userId, CancellationToken cancellationToken = default)
    {
        var repository = await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        var policy = RetentionPolicyValidator.Validate(request, repository);

        await using var connection = await OpenAsync(cancellationToken);
        await RetentionSchema.EnsureItemColumnsAsync(connection, repository.ItemsTableName, cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await LockFolderAsync(connection, tx, repositoryId, cancellationToken);

        var before = await GetAsync(connection, tx, repositoryId, tenantId, policyId, cancellationToken);
        if (before == null)
            return null;
        await EnsureUniqueNameAsync(connection, tx, repositoryId, tenantId, policy.Name, policyId, cancellationToken);

        const string sql = """
            UPDATE repository."RetentionPolicies"
            SET "Name" = @Name, "Description" = @Description, "TriggerSource" = @TriggerSource,
                "DurationValue" = @DurationValue, "DurationUnit" = @DurationUnit, "Action" = @Action,
                "MatchType" = @MatchType, "ConditionsJson" = @ConditionsJson, "RequireApproval" = @RequireApproval,
                "NotifyOwner" = @NotifyOwner, "IsEnabled" = @IsEnabled, "AiGenerated" = @AiGenerated,
                "ModifiedBy" = @UserId, "ModifiedAtUtc" = now()
            WHERE "Id" = @Id AND "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            AddPolicyParameters(cmd, policy);
            cmd.Parameters.AddWithValue("@Id", policyId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@UserId", (object?)userId ?? DBNull.Value);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, RetentionAuditEvents.PolicyChanged, userId,
            PolicyId: policyId, PolicyName: policy.Name, Details: new { before, after = policy }), cancellationToken);

        var updated = await GetAsync(connection, tx, repositoryId, tenantId, policyId, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return updated;
    }

    public async Task<RetentionPolicyDto?> SetEnabledAsync(
        Guid repositoryId, Guid tenantId, Guid policyId, bool isEnabled, Guid? userId, CancellationToken cancellationToken = default)
    {
        await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);

        const string sql = """
            UPDATE repository."RetentionPolicies"
            SET "IsEnabled" = @IsEnabled, "ModifiedBy" = @UserId, "ModifiedAtUtc" = now()
            WHERE "Id" = @Id AND "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false
            RETURNING "Name";
            """;
        string? name;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@IsEnabled", isEnabled);
            cmd.Parameters.AddWithValue("@UserId", (object?)userId ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@Id", policyId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            name = await cmd.ExecuteScalarAsync(cancellationToken) as string;
        }

        if (name == null)
            return null;

        await RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, RetentionAuditEvents.PolicyChanged, userId,
            PolicyId: policyId, PolicyName: name, Details: new { isEnabled }), cancellationToken);
        var result = await GetAsync(connection, tx, repositoryId, tenantId, policyId, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return result;
    }

    public async Task<IReadOnlyList<RetentionPolicyDto>> ReorderAsync(
        Guid repositoryId, Guid tenantId, IReadOnlyList<Guid> policyIds, Guid? userId, CancellationToken cancellationToken = default)
    {
        await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);
        await LockFolderAsync(connection, tx, repositoryId, cancellationToken);

        var current = await ListAsync(connection, tx, repositoryId, tenantId, cancellationToken);
        var ids = policyIds ?? Array.Empty<Guid>();
        if (ids.Count != current.Count || ids.Distinct().Count() != ids.Count || !current.All(p => ids.Contains(p.Id)))
            throw new RetentionValidationException(new[] { "The new order must list every policy of this folder exactly once." });

        const string sql = """
            UPDATE repository."RetentionPolicies" p
            SET "SortOrder" = o.ord - 1
            FROM unnest(@Ids) WITH ORDINALITY AS o(id, ord)
            WHERE p."Id" = o.id AND p."RepositoryId" = @RepositoryId AND p."TenantId" = @TenantId;
            """;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@Ids", ids.ToArray());
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            await cmd.ExecuteNonQueryAsync(cancellationToken);
        }

        await RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, RetentionAuditEvents.PoliciesReordered, userId,
            Details: new { order = ids }), cancellationToken);
        var result = await ListAsync(connection, tx, repositoryId, tenantId, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return result;
    }

    public async Task<bool> DeleteAsync(Guid repositoryId, Guid tenantId, Guid policyId, Guid? userId, CancellationToken cancellationToken = default)
    {
        await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        await using var connection = await OpenAsync(cancellationToken);
        await using var tx = await connection.BeginTransactionAsync(cancellationToken);

        const string sql = """
            UPDATE repository."RetentionPolicies"
            SET "IsDeleted" = true, "IsEnabled" = false, "ModifiedBy" = @UserId, "ModifiedAtUtc" = now()
            WHERE "Id" = @Id AND "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false
            RETURNING "Name";
            """;
        string? name;
        await using (var cmd = new NpgsqlCommand(sql, connection, tx))
        {
            cmd.Parameters.AddWithValue("@UserId", (object?)userId ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@Id", policyId);
            cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
            cmd.Parameters.AddWithValue("@TenantId", tenantId);
            name = await cmd.ExecuteScalarAsync(cancellationToken) as string;
        }

        if (name == null)
            return false;

        // Items waiting for approval under this policy are released.
        await using (var cancel = new NpgsqlCommand("""
            UPDATE repository."RetentionApprovals"
            SET "Status" = 'cancelled', "DecidedBy" = @UserId, "DecidedAtUtc" = now(), "DecisionNote" = 'Policy deleted'
            WHERE "PolicyId" = @Id AND "TenantId" = @TenantId AND "Status" = 'pending';
            """, connection, tx))
        {
            cancel.Parameters.AddWithValue("@UserId", (object?)userId ?? DBNull.Value);
            cancel.Parameters.AddWithValue("@Id", policyId);
            cancel.Parameters.AddWithValue("@TenantId", tenantId);
            await cancel.ExecuteNonQueryAsync(cancellationToken);
        }

        await RetentionAuditWriter.WriteAsync(connection, tx, new RetentionAuditEntry(
            tenantId, repositoryId, RetentionAuditEvents.PolicyDeleted, userId,
            PolicyId: policyId, PolicyName: name), cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return true;
    }

    public async Task<RetentionSourcesDto> GetSourcesAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken = default)
    {
        var repository = await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);

        var triggers = new List<RetentionTriggerSourceDto>
        {
            new(RetentionSourceKeys.Uploaded, "Upload date", "system", null),
            new(RetentionSourceKeys.LastActivity, "Last activity date", "system", null),
        };
        triggers.AddRange(repository.Fields
            .Where(RetentionPolicyValidator.IsDateField)
            .OrderBy(f => f.OrderId ?? int.MaxValue).ThenBy(f => f.Name)
            .Select(f => new RetentionTriggerSourceDto(
                RetentionSourceKeys.Field(f.Id), f.Name, "field", RetentionPolicyValidator.SuggestRole(f.Name))));

        IReadOnlyList<string> statuses = Array.Empty<string>();
        IReadOnlyList<string> fileTypes = Array.Empty<string>();
        if (RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
        {
            await using var connection = await OpenAsync(cancellationToken);
            var columns = await RepositoryItemTableColumns.LoadAsync(connection, repository.ItemsTableName, cancellationToken);
            if (columns.Count > 0)
            {
                statuses = await DistinctAsync(connection, repository.ItemsTableName, "status", repositoryId, cancellationToken);
                fileTypes = await DistinctAsync(connection, repository.ItemsTableName, "file_type", repositoryId, cancellationToken);
            }
        }

        var conditions = new List<RetentionConditionFieldDto>
        {
            new(RetentionSourceKeys.Status, "Status", "text", RetentionOperators.Text, statuses),
            new(RetentionSourceKeys.Owner, "Owner (uploaded by)", "text", new[] { RetentionOperators.EqualsOp, RetentionOperators.NotEquals }, Array.Empty<string>()),
            new(RetentionSourceKeys.FileType, "File type", "text", RetentionOperators.Text, fileTypes),
        };
        conditions.AddRange(repository.Fields
            .OrderBy(f => f.OrderId ?? int.MaxValue).ThenBy(f => f.Name)
            .Select(f =>
            {
                var type = RetentionPolicyValidator.DataTypeOf(f);
                return new RetentionConditionFieldDto(
                    RetentionSourceKeys.Field(f.Id), f.Name, type,
                    type == "text" ? RetentionOperators.Text : RetentionOperators.Ordered,
                    ParseOptions(f.OptionsJson));
            }));

        return new RetentionSourcesDto(triggers, conditions);
    }

    public async Task<IReadOnlyList<string>> GetValuesAsync(
        Guid repositoryId, Guid tenantId, string field, string? search, int limit, CancellationToken cancellationToken = default)
    {
        var repository = await RequireRepositoryAsync(repositoryId, tenantId, cancellationToken);
        limit = Math.Clamp(limit, 1, 50);
        var term = (search ?? string.Empty).Trim();

        // Options defined on the field itself (single select) come first, filtered the same way.
        var options = new List<string>();
        if (RetentionSourceKeys.TryParseField(field, out var fieldId)
            && repository.Fields.FirstOrDefault(f => f.Id == fieldId) is { } def)
            options.AddRange(ParseOptions(def.OptionsJson));

        var values = new List<string>();
        if (RepositorySqlHelper.IsValidItemsTableName(repository.ItemsTableName))
        {
            await using var connection = await OpenAsync(cancellationToken);
            var columns = await RetentionEvaluator.LoadColumnTypesAsync(connection, repository.ItemsTableName, cancellationToken);
            var column = field switch
            {
                RetentionSourceKeys.Status => columns.ContainsKey("status") ? "status" : null,
                RetentionSourceKeys.FileType => columns.ContainsKey("file_type") ? "file_type" : null,
                _ when fieldId != Guid.Empty => ResolveColumn(repository, columns, fieldId),
                _ => null // owner is chosen from users, not typed
            };

            if (column != null)
            {
                var columnRef = RepositorySqlHelper.PhysicalColumnRef(column);
                var sql = $"""
                    SELECT mode() WITHIN GROUP (ORDER BY v) AS v  -- the most common spelling ("Paid" vs "paid")
                    FROM (
                        SELECT TRIM(CAST({columnRef} AS text)) AS v
                        FROM {RepositorySqlHelper.QualifiedItemsTable(repository.ItemsTableName)}
                        WHERE repository_id = @RepositoryId AND tenant_id = @TenantId AND is_deleted = false
                          AND {columnRef} IS NOT NULL
                    ) d
                    WHERE v <> '' AND (@Term = '' OR v ILIKE @Like ESCAPE '\')
                    GROUP BY lower(v)
                    ORDER BY lower(v)
                    LIMIT @Limit;
                    """;
                await using var cmd = new NpgsqlCommand(sql, connection);
                cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
                cmd.Parameters.AddWithValue("@TenantId", tenantId);
                cmd.Parameters.AddWithValue("@Term", term);
                cmd.Parameters.AddWithValue("@Like", "%" + RetentionSqlBuilder.EscapeLike(term) + "%");
                cmd.Parameters.AddWithValue("@Limit", limit);
                await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                    values.Add(reader.GetString(0));
            }
        }

        return options
            .Where(o => term.Length == 0 || o.Contains(term, StringComparison.OrdinalIgnoreCase))
            .Concat(values)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(limit)
            .ToList();
    }

    private static string? ResolveColumn(RepositoryDetailDto repository, IReadOnlyDictionary<string, string> columns, Guid fieldId)
    {
        var def = repository.Fields.FirstOrDefault(f => f.Id == fieldId);
        if (def == null)
            return null;
        foreach (var candidate in new[] { def.SqlColumnName, RepositoryFieldAliases.Canonicalize(def.Name) })
        {
            var match = columns.Keys.FirstOrDefault(k => string.Equals(k, candidate, StringComparison.OrdinalIgnoreCase));
            if (match != null)
                return match;
        }

        return null;
    }

    private async Task<RepositoryDetailDto> RequireRepositoryAsync(Guid repositoryId, Guid tenantId, CancellationToken cancellationToken) =>
        await _loadRepository(repositoryId, tenantId, cancellationToken)
        ?? throw new InvalidOperationException("Repository not found.");

    private async Task<NpgsqlConnection> OpenAsync(CancellationToken cancellationToken)
    {
        var connectionString = _connectionProvider.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved.");
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken);
        await RetentionSchema.EnsureTablesAsync(connection, cancellationToken);
        return connection;
    }

    /// <summary>Serialises writes per folder so SortOrder and name checks cannot race.</summary>
    private static async Task LockFolderAsync(NpgsqlConnection connection, NpgsqlTransaction tx, Guid repositoryId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("SELECT pg_advisory_xact_lock(hashtextextended(@Key, 0));", connection, tx);
        cmd.Parameters.AddWithValue("@Key", "retention:" + repositoryId.ToString("N"));
        await cmd.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task EnsureUniqueNameAsync(
        NpgsqlConnection connection, NpgsqlTransaction tx, Guid repositoryId, Guid tenantId, string name, Guid? exceptId, CancellationToken cancellationToken)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM repository."RetentionPolicies"
            WHERE "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false
              AND lower("Name") = lower(@Name) AND (@ExceptId IS NULL OR "Id" <> @ExceptId)
            LIMIT 1;
            """, connection, tx);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        cmd.Parameters.AddWithValue("@Name", name);
        cmd.Parameters.Add(new NpgsqlParameter("@ExceptId", NpgsqlDbType.Uuid) { Value = (object?)exceptId ?? DBNull.Value });
        if (await cmd.ExecuteScalarAsync(cancellationToken) != null)
            throw new RetentionValidationException(new[] { "Another policy in this folder already has that name." });
    }

    private static void AddPolicyParameters(NpgsqlCommand cmd, RetentionPolicyUpsertRequest policy)
    {
        cmd.Parameters.AddWithValue("@Name", policy.Name);
        cmd.Parameters.AddWithValue("@Description", (object?)policy.Description ?? DBNull.Value);
        cmd.Parameters.AddWithValue("@TriggerSource", policy.TriggerSource);
        cmd.Parameters.AddWithValue("@DurationValue", policy.DurationValue);
        cmd.Parameters.AddWithValue("@DurationUnit", policy.DurationUnit);
        cmd.Parameters.AddWithValue("@Action", policy.Action);
        cmd.Parameters.AddWithValue("@MatchType", policy.MatchType);
        cmd.Parameters.Add(new NpgsqlParameter("@ConditionsJson", NpgsqlDbType.Jsonb)
        {
            Value = JsonSerializer.Serialize(policy.Conditions ?? Array.Empty<RetentionConditionDto>(), Json)
        });
        cmd.Parameters.AddWithValue("@RequireApproval", policy.RequireApproval);
        cmd.Parameters.AddWithValue("@NotifyOwner", policy.NotifyOwner);
        cmd.Parameters.AddWithValue("@IsEnabled", policy.IsEnabled);
        cmd.Parameters.AddWithValue("@AiGenerated", policy.AiGenerated);
    }

    private const string SelectColumns = """
        "Id", "RepositoryId", "Name", "Description", "TriggerSource", "DurationValue", "DurationUnit", "Action",
        "MatchType", "ConditionsJson"::text, "RequireApproval", "NotifyOwner", "IsEnabled", "SortOrder", "AiGenerated",
        "CreatedAtUtc", "ModifiedAtUtc"
        """;

    internal static async Task<IReadOnlyList<RetentionPolicyDto>> ListAsync(
        NpgsqlConnection connection, NpgsqlTransaction? tx, Guid repositoryId, Guid tenantId, CancellationToken cancellationToken)
    {
        var sql = $"""
            SELECT {SelectColumns}
            FROM repository."RetentionPolicies"
            WHERE "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false
            ORDER BY "SortOrder", "CreatedAtUtc", "Id";
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return await ReadAsync(cmd, cancellationToken);
    }

    private static async Task<RetentionPolicyDto?> GetAsync(
        NpgsqlConnection connection, NpgsqlTransaction? tx, Guid repositoryId, Guid tenantId, Guid policyId, CancellationToken cancellationToken)
    {
        var sql = $"""
            SELECT {SelectColumns}
            FROM repository."RetentionPolicies"
            WHERE "Id" = @Id AND "RepositoryId" = @RepositoryId AND "TenantId" = @TenantId AND "IsDeleted" = false;
            """;
        await using var cmd = new NpgsqlCommand(sql, connection, tx);
        cmd.Parameters.AddWithValue("@Id", policyId);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        cmd.Parameters.AddWithValue("@TenantId", tenantId);
        return (await ReadAsync(cmd, cancellationToken)).FirstOrDefault();
    }

    private static async Task<IReadOnlyList<RetentionPolicyDto>> ReadAsync(NpgsqlCommand cmd, CancellationToken cancellationToken)
    {
        var list = new List<RetentionPolicyDto>();
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            list.Add(new RetentionPolicyDto(
                reader.GetGuid(0),
                reader.GetGuid(1),
                reader.GetString(2),
                reader.IsDBNull(3) ? null : reader.GetString(3),
                reader.GetString(4),
                reader.GetInt32(5),
                reader.GetString(6),
                reader.GetString(7),
                reader.GetString(8),
                JsonSerializer.Deserialize<List<RetentionConditionDto>>(reader.GetString(9), Json) ?? new List<RetentionConditionDto>(),
                reader.GetBoolean(10),
                reader.GetBoolean(11),
                reader.GetBoolean(12),
                reader.GetInt32(13),
                reader.GetBoolean(14),
                reader.GetDateTime(15),
                reader.IsDBNull(16) ? null : reader.GetDateTime(16)));
        }

        return list;
    }

    private static async Task<IReadOnlyList<string>> DistinctAsync(
        NpgsqlConnection connection, string itemsTable, string column, Guid repositoryId, CancellationToken cancellationToken)
    {
        // Column names here are fixed system columns, never user input.
        var sql = $"""
            SELECT DISTINCT TRIM({column}) AS v FROM {RepositorySqlHelper.QualifiedItemsTable(itemsTable)}
            WHERE repository_id = @RepositoryId AND is_deleted = false AND {column} IS NOT NULL AND TRIM({column}) <> ''
            ORDER BY v LIMIT 50;
            """;
        var list = new List<string>();
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@RepositoryId", repositoryId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            list.Add(reader.GetString(0));
        return list;
    }

    private static IReadOnlyList<string> ParseOptions(string? optionsJson)
    {
        if (string.IsNullOrWhiteSpace(optionsJson))
            return Array.Empty<string>();
        try
        {
            using var doc = JsonDocument.Parse(optionsJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Array)
                return Array.Empty<string>();
            return doc.RootElement.EnumerateArray()
                .Select(e => e.ValueKind == JsonValueKind.String ? e.GetString()
                    : e.ValueKind == JsonValueKind.Object && e.TryGetProperty("value", out var v) ? v.ToString()
                    : e.ValueKind == JsonValueKind.Object && e.TryGetProperty("label", out var l) ? l.ToString()
                    : null)
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Select(s => s!)
                .Distinct()
                .Take(100)
                .ToList();
        }
        catch (JsonException)
        {
            return Array.Empty<string>();
        }
    }
}
