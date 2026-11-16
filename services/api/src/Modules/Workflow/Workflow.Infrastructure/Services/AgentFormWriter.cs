using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.MultiTenancy;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>
/// Agent Builder P2-C. Database side of the generic output mapper. Every database method below is COPY-ADAPTED from private methods of
/// <c>FtlAgentPipelineService</c> (which must stay untouched in Phase 2); Phase 5 dedupes when the legacy FTL node retires:
/// <list type="bullet">
/// <item><see cref="LoadControlsAsync"/> from LoadFtlFormControlsAsync (+ form JSON for options/required);</item>
/// <item><see cref="LoadExistingFormDataAsync"/> from LoadExistingFormDataAsync;</item>
/// <item><see cref="EnsureEzfbColumnsAsync"/> from EnsureEzfbColumnsForMappedFieldsAsync;</item>
/// <item><see cref="WriteTableColumnsAsync"/> from WriteFormTableColumnsAsync;</item>
/// <item><see cref="SyncTablesToMailboxAsync"/> from SyncLineItemsToMailboxAsync;</item>
/// <item><see cref="LoadEzfbColumnsAsync"/> from LoadEzfbColumnsAsync;</item>
/// <item>the write order and mailbox propagation of <see cref="WriteAsync"/> from the regenerate paths (RegenerateFormAsync).</item>
/// </list>
/// The pure pieces (RemapFieldsToJsonIdsAsync, AddMappedControl, FormatQualifierTable, RemapTableKeysToControlNames, MergeQuoteFormData,
/// NonEmptyFormKeys, KeepAddedFields) live in <see cref="AgentMapperCore"/> and <see cref="AgentFormText"/>.
/// </summary>
public sealed class AgentFormWriter : IAgentFormStore
{
    private readonly ITenantConnectionProvider _connectionProvider;
    private readonly IWorkflowLegacyMailboxSyncService _mailbox;
    private readonly IWorkflowApAgentMoveNextService _moveNext;
    private readonly IFormJsonStorageService _formJsonStorage;
    private readonly ILogger<AgentFormWriter> _logger;

    public AgentFormWriter(
        ITenantConnectionProvider connectionProvider,
        IWorkflowLegacyMailboxSyncService mailbox,
        IWorkflowApAgentMoveNextService moveNext,
        IFormJsonStorageService formJsonStorage,
        ILogger<AgentFormWriter> logger)
    {
        _connectionProvider = connectionProvider;
        _mailbox = mailbox;
        _moveNext = moveNext;
        _formJsonStorage = formJsonStorage;
        _logger = logger;
    }

    public async Task<AgentFormTarget?> ResolveTargetAsync(Guid workflowId, Guid instanceId, string formId, CancellationToken cancellationToken = default)
    {
        var identity = await _mailbox.TryGetProcessFormIdentityAsync(workflowId, instanceId, cancellationToken);
        if (identity?.FormEntryId is not { } entryId || entryId == Guid.Empty)
            return null;
        return new AgentFormTarget(string.IsNullOrWhiteSpace(formId) ? identity.Value.FormId ?? string.Empty : formId, entryId);
    }

    public async Task<int> WriteAsync(AgentFormWriteRequest request, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.FormId) || request.FormEntryId == Guid.Empty)
            return 0;
        var clear = request.ClearFields ?? [];

        await EnsureEzfbColumnsAsync(request.FormId, request.FormData, cancellationToken);
        var updated = await _moveNext.ApplyFormDataToEzfbAsync(
            request.FormId, request.FormEntryId, request.FormData, request.LineItemsJson, cancellationToken);
        // ApplyFormDataToEzfbAsync skips empty values, so a value that must disappear is cleared here.
        await ClearColumnsAsync(request.FormId, request.FormEntryId, clear, cancellationToken);
        await WriteTableColumnsAsync(request.FormId, request.FormEntryId, request.Tables, cancellationToken);
        await SyncTablesToMailboxAsync(request.WorkflowId, request.InstanceId, request.Tables, cancellationToken);

        // The mailbox row keeps everything the ticket already holds; only the written keys change.
        var existing = await LoadExistingFormDataAsync(request.WorkflowId, request.InstanceId, cancellationToken);
        var merged = AgentFormText.OverlayFormData(existing, request.FormData);
        foreach (var key in clear)
            merged.Remove(key); // the mailbox form_data is replaced as a whole, so a missing key is an emptied one
        var mailboxJson = MoveToNextStepFormDataComposer.FromParsedFields(merged, request.LineItemsJson);
        if (!string.IsNullOrWhiteSpace(mailboxJson))
        {
            await _mailbox.PropagateInstanceFormDataAsync(
                request.WorkflowId, request.InstanceId,
                new MailboxFormSnapshot(request.FormId, request.FormEntryId, mailboxJson),
                cancellationToken);
        }

        _logger.LogInformation(
            "Agent output written to form {FormId} for instance {InstanceId}: {Updated} ezfb column(s) refreshed. Step not moved.",
            request.FormId, request.InstanceId, updated);
        return updated;
    }

    public async Task<IReadOnlyList<AgentFormControl>> LoadControlsAsync(string formId, CancellationToken cancellationToken = default)
    {
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs) || string.IsNullOrWhiteSpace(formId))
            return [];

        var details = await LoadFormJsonDetailsAsync(formId, cancellationToken);
        var controls = new List<AgentFormControl>();
        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        await using (var alter = new NpgsqlCommand(
            """ALTER TABLE dbo."wFormControl" ADD COLUMN IF NOT EXISTS "columnName" varchar(200) NULL;""",
            connection))
            await alter.ExecuteNonQueryAsync(cancellationToken);
        const string sql = """
            SELECT id, "parentId", "jsonId", name, type, "columnName"
            FROM dbo."wFormControl"
            WHERE "wFormId" = @FormId AND "isDeleted" = false
              AND "jsonId" IS NOT NULL AND BTRIM("jsonId") <> ''
            ORDER BY "parentId", id
            """;
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@FormId", formId);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var jsonId = reader.GetString(2).Trim();
            var dbName = reader.IsDBNull(3) ? null : reader.GetString(3);
            details.TryGetValue(jsonId, out var detail);
            var label = !string.IsNullOrWhiteSpace(detail.Label)
                ? detail.Label!.Trim()
                : !string.IsNullOrWhiteSpace(dbName) && !string.Equals(dbName.Trim(), jsonId, StringComparison.OrdinalIgnoreCase)
                    ? dbName.Trim()
                    : jsonId;
            controls.Add(new AgentFormControl(
                reader.GetInt32(0),
                reader.IsDBNull(1) ? 0 : reader.GetInt32(1),
                jsonId,
                label,
                reader.IsDBNull(4) ? string.Empty : reader.GetString(4),
                reader.IsDBNull(5) ? null : reader.GetString(5),
                string.IsNullOrWhiteSpace(dbName) ? null : dbName.Trim(),
                detail.Required,
                detail.Options));
        }

        return controls;
    }

    internal readonly record struct FormJsonDetail(string? Label, bool Required, IReadOnlyList<string>? Options);

    /// <summary>
    /// Label, required flag and choices per control id from the form JSON. UNVERIFIED against live form JSON: choices are read from
    /// <c>settings.specific.customOptions</c> (comma separated, as the form builder writes it) or an <c>options</c> array; required from
    /// <c>settings.general.required</c> or <c>visibility</c> = REQUIRE(D). A form that lists no choices means "any value".
    /// </summary>
    private async Task<Dictionary<string, FormJsonDetail>> LoadFormJsonDetailsAsync(string formId, CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, FormJsonDetail>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var json = await _formJsonStorage.GetFormJsonAsync(formId, cancellationToken);
            if (string.IsNullOrWhiteSpace(json))
                return result;
            using var doc = JsonDocument.Parse(json);
            CollectDetails(doc.RootElement, result);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            _logger.LogDebug(ex, "Form JSON for {FormId} could not be read for control details.", formId);
        }

        return result;
    }

    internal static void CollectDetails(JsonElement element, Dictionary<string, FormJsonDetail> into)
    {
        if (element.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in element.EnumerateArray())
                CollectDetails(item, into);
            return;
        }

        if (element.ValueKind != JsonValueKind.Object)
            return;

        if (element.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
            && element.TryGetProperty("type", out var type) && type.ValueKind == JsonValueKind.String)
        {
            string? label = element.TryGetProperty("label", out var l) && l.ValueKind == JsonValueKind.String ? l.GetString() : null;
            var required = false;
            List<string>? options = null;
            if (element.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object)
            {
                if (settings.TryGetProperty("general", out var general) && general.ValueKind == JsonValueKind.Object)
                {
                    if (general.TryGetProperty("required", out var req))
                        required = req.ValueKind == JsonValueKind.True;
                    if (general.TryGetProperty("visibility", out var vis) && vis.ValueKind == JsonValueKind.String)
                        required |= vis.GetString()!.StartsWith("REQUIRE", StringComparison.OrdinalIgnoreCase);
                }

                if (settings.TryGetProperty("specific", out var specific) && specific.ValueKind == JsonValueKind.Object)
                {
                    if (specific.TryGetProperty("customOptions", out var custom) && custom.ValueKind == JsonValueKind.String
                        && !string.IsNullOrWhiteSpace(custom.GetString()))
                    {
                        options = custom.GetString()!.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
                    }
                    else if (specific.TryGetProperty("options", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        options = arr.EnumerateArray()
                            .Select(o => o.ValueKind == JsonValueKind.String ? o.GetString()
                                : o.ValueKind == JsonValueKind.Object && o.TryGetProperty("label", out var ol) && ol.ValueKind == JsonValueKind.String ? ol.GetString() : null)
                            .Where(o => !string.IsNullOrWhiteSpace(o)).Select(o => o!).ToList();
                    }
                }
            }

            into[id.GetString()!] = new FormJsonDetail(label, required, options is { Count: > 0 } ? options : null);
        }

        foreach (var prop in element.EnumerateObject())
            CollectDetails(prop.Value, into);
    }

    public async Task<string?> LoadExistingFormDataAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default)
    {
        var suffix = workflowId.ToString("N")[..8];
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs))
            return null;

        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        foreach (var prefix in new[] { "inbox", "sent", "completed" })
        {
            var sql = $"""
                SELECT form_data
                FROM workflow.{prefix}_{suffix}
                WHERE workflow_instance_id::text = @InstanceId
                  AND form_data IS NOT NULL
                  AND BTRIM(form_data) <> ''
                ORDER BY id DESC
                LIMIT 1
                """;
            try
            {
                await using var cmd = new NpgsqlCommand(sql, connection);
                cmd.Parameters.AddWithValue("@InstanceId", instanceId.ToString("D"));
                var value = await cmd.ExecuteScalarAsync(cancellationToken);
                if (value is string text && !string.IsNullOrWhiteSpace(text))
                    return text;
            }
            catch (PostgresException)
            {
            }
        }

        return null;
    }

    /// <summary>Missing ezfb columns are created from the control label and wFormControl.columnName is backfilled (same SQL as FTL).</summary>
    private async Task EnsureEzfbColumnsAsync(string formId, IReadOnlyDictionary<string, string> formData, CancellationToken cancellationToken)
    {
        if (formData.Count == 0)
            return;
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs))
            return;

        var controls = AgentFormText.TopLevel(await LoadControlsAsync(formId, cancellationToken));
        if (controls.Count == 0)
            return;

        var tableName = $"ezfb_{FormIdNaming.GetEzfbTableSuffix(formId)}_items";
        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        var existing = await LoadEzfbColumnsAsync(connection, tableName, cancellationToken);
        if (existing.Count == 0)
            return;

        foreach (var root in controls)
        {
            if (!formData.ContainsKey(root.JsonId))
                continue;

            string physical;
            if (EzfbColumnNaming.TryResolveEzfbColumn(root.ColumnName, root.Label, root.JsonId, existing, out var resolved, out _))
                physical = resolved;
            else if (!string.IsNullOrWhiteSpace(root.ColumnName))
                physical = root.ColumnName.Trim();
            else if (!EzfbColumnNaming.TryToColumnNameFromLabel(root.Label, out physical)
                     && !EzfbColumnNaming.TryToColumnName(root.JsonId, out physical))
                continue;

            var escaped = physical.Replace("\"", "\"\"", StringComparison.Ordinal);
            await using (var alter = new NpgsqlCommand(
                $"ALTER TABLE dbo.\"{tableName}\" ADD COLUMN IF NOT EXISTS \"{escaped}\" text NULL;", connection))
                await alter.ExecuteNonQueryAsync(cancellationToken);
            existing.Add(physical);

            if (string.IsNullOrWhiteSpace(root.ColumnName))
            {
                await using var backfill = new NpgsqlCommand(
                    """
                    UPDATE dbo."wFormControl"
                    SET "columnName" = @Physical
                    WHERE "wFormId" = @FormId AND "jsonId" = @JsonId
                      AND ("columnName" IS NULL OR BTRIM("columnName") = '')
                    """,
                    connection);
                backfill.Parameters.AddWithValue("@Physical", physical);
                backfill.Parameters.AddWithValue("@FormId", formId);
                backfill.Parameters.AddWithValue("@JsonId", root.JsonId);
                await backfill.ExecuteNonQueryAsync(cancellationToken);
            }
        }
    }

    /// <summary>Sets the ezfb column of each listed control to NULL (the ticket's stored value is removed).</summary>
    private async Task ClearColumnsAsync(string formId, Guid formEntryId, IReadOnlyList<string> jsonIds, CancellationToken cancellationToken)
    {
        if (jsonIds.Count == 0)
            return;
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs))
            return;
        var controls = await LoadControlsAsync(formId, cancellationToken);
        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        await ClearColumnsAsync(connection, formId, formEntryId, jsonIds, controls, cancellationToken);
    }

    internal static async Task<int> ClearColumnsAsync(
        NpgsqlConnection connection, string formId, Guid formEntryId, IReadOnlyList<string> jsonIds,
        IReadOnlyList<AgentFormControl> controls, CancellationToken cancellationToken)
    {
        var tableName = $"ezfb_{FormIdNaming.GetEzfbTableSuffix(formId)}_items";
        var existing = await LoadEzfbColumnsAsync(connection, tableName, cancellationToken);
        var cleared = 0;
        foreach (var jsonId in jsonIds)
        {
            var control = controls.FirstOrDefault(c => string.Equals(c.JsonId, jsonId, StringComparison.OrdinalIgnoreCase));
            if (control is null
                || !EzfbColumnNaming.TryResolveEzfbColumn(control.ColumnName, control.Label, control.JsonId, existing, out var physical, out _))
                continue; // no physical column: nothing stored there

            var escaped = physical.Replace("\"", "\"\"", StringComparison.Ordinal);
            await using var update = new NpgsqlCommand($"UPDATE dbo.\"{tableName}\" SET \"{escaped}\" = NULL WHERE item_id = @ItemId;", connection);
            update.Parameters.AddWithValue("@ItemId", formEntryId);
            cleared += await update.ExecuteNonQueryAsync(cancellationToken);
        }

        return cleared;
    }

    /// <summary>Whole-column write of each mapped table (ezfb tables bind by column name).</summary>
    private async Task WriteTableColumnsAsync(string formId, Guid formEntryId, IReadOnlyList<AgentMappedTable> tables, CancellationToken cancellationToken)
    {
        if (tables.Count == 0)
            return;
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs))
            return;

        var tableName = $"ezfb_{FormIdNaming.GetEzfbTableSuffix(formId)}_items";
        var table = $"dbo.\"{tableName}\"";
        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        var existing = await LoadEzfbColumnsAsync(connection, tableName, cancellationToken);
        foreach (var column in tables)
        {
            if (!EzfbColumnNaming.TryResolveEzfbColumn(column.ColumnName, column.Label, column.ControlJsonId, existing, out var physical, out _))
            {
                if (!string.IsNullOrWhiteSpace(column.ColumnName))
                    physical = column.ColumnName.Trim();
                else if (!EzfbColumnNaming.TryToColumnNameFromLabel(column.Label, out physical)
                         && !EzfbColumnNaming.TryToColumnName(column.ControlJsonId, out physical))
                    continue;
            }

            var escaped = physical.Replace("\"", "\"\"", StringComparison.Ordinal);
            await using (var alter = new NpgsqlCommand(
                $"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS \"{escaped}\" text NULL;", connection))
                await alter.ExecuteNonQueryAsync(cancellationToken);

            await using var update = new NpgsqlCommand($"UPDATE {table} SET \"{escaped}\" = @Value WHERE item_id = @ItemId;", connection);
            update.Parameters.AddWithValue("@Value", string.IsNullOrWhiteSpace(column.EzfbJson) ? column.Json : column.EzfbJson);
            update.Parameters.AddWithValue("@ItemId", formEntryId);
            await update.ExecuteNonQueryAsync(cancellationToken);
            existing.Add(physical);
        }
    }

    /// <summary>Inbox form_data is what the open ticket renders: copy the tables onto the mailbox rows too (the FTL version syncs line items only; this one syncs every mapped table).</summary>
    private async Task SyncTablesToMailboxAsync(Guid workflowId, Guid instanceId, IReadOnlyList<AgentMappedTable> tables, CancellationToken cancellationToken)
    {
        var items = tables.Where(t => !string.IsNullOrWhiteSpace(t.ControlJsonId) && !string.IsNullOrWhiteSpace(t.Json)).ToList();
        if (items.Count == 0)
            return;
        var tenantCs = _connectionProvider.ConnectionString;
        if (string.IsNullOrWhiteSpace(tenantCs))
            return;

        var suffix = workflowId.ToString("N")[..8];
        var instanceKey = instanceId.ToString("N");
        await using var connection = new NpgsqlConnection(tenantCs);
        await connection.OpenAsync(cancellationToken);
        foreach (var prefix in new[] { "inbox", "sent", "completed" })
        {
            var tableName = $"workflow.{prefix}_{suffix}";
            string? current;
            try
            {
                await using var read = new NpgsqlCommand(
                    $"""
                    SELECT form_data
                    FROM {tableName}
                    WHERE REPLACE(LOWER(workflow_instance_id::text), '-', '') = @InstanceId
                    ORDER BY id DESC
                    LIMIT 1
                    """,
                    connection);
                read.Parameters.AddWithValue("@InstanceId", instanceKey);
                var value = await read.ExecuteScalarAsync(cancellationToken);
                current = value == null || value == DBNull.Value ? null : Convert.ToString(value);
            }
            catch (PostgresException)
            {
                continue;
            }

            if (string.IsNullOrWhiteSpace(current))
                continue;

            JsonObject? root;
            try
            {
                root = JsonNode.Parse(current) as JsonObject;
            }
            catch (JsonException)
            {
                continue;
            }

            if (root == null)
                continue;

            foreach (var item in items)
            {
                try
                {
                    root[item.ControlJsonId] = JsonNode.Parse(item.Json);
                }
                catch (JsonException)
                {
                    root[item.ControlJsonId] = item.Json;
                }
            }

            await using var update = new NpgsqlCommand(
                $"""
                UPDATE {tableName}
                SET form_data = @FormData
                WHERE REPLACE(LOWER(workflow_instance_id::text), '-', '') = @InstanceId
                """,
                connection);
            update.Parameters.AddWithValue("@FormData", root.ToJsonString());
            update.Parameters.AddWithValue("@InstanceId", instanceKey);
            await update.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    private static async Task<HashSet<string>> LoadEzfbColumnsAsync(NpgsqlConnection connection, string tableName, CancellationToken cancellationToken)
    {
        const string sql = """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'dbo' AND table_name = @TableName
            """;
        var columns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        await using var cmd = new NpgsqlCommand(sql, connection);
        cmd.Parameters.AddWithValue("@TableName", tableName);
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            columns.Add(reader.GetString(0));
        return columns;
    }
}
