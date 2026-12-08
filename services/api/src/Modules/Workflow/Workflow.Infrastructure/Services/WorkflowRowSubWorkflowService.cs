using System.Text.Json.Nodes;
using MediatR;
using Microsoft.Extensions.Logging;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.StartWorkflow;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <inheritdoc cref="IWorkflowRowSubWorkflowService"/>
/// <remarks>
/// Setting on the block (all ids, nothing hardcoded):
/// <c>rowSubWorkflow = { enabled, subWorkflowId, tableFieldId, conditionColumnId?, conditionValue?, keyColumnId? }</c>.
/// The sub-request's fields are filled from fields with the same label; its table with the same label
/// as the source table gets only the matching row (columns matched by name). The row key (the key
/// column's value, else the row's own <c>_rowId</c>) is stored on the link in
/// <c>workflow.sub_process_links.row_key</c>, which is how a row is never started twice.
/// </remarks>
public sealed class WorkflowRowSubWorkflowService : IWorkflowRowSubWorkflowService
{
    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowJsonStorageService _workflowJsons;
    private readonly IFormJsonStorageService _formJsons;
    private readonly IWorkflowRepository _workflows;
    private readonly IWorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IWorkflowEzfbFormDataLoader _formData;
    private readonly IWorkflowSubProcessService _subProcesses;
    private readonly IMediator _mediator;
    private readonly ILogger<WorkflowRowSubWorkflowService> _logger;

    public WorkflowRowSubWorkflowService(
        ITenantContext tenantContext,
        IWorkflowJsonStorageService workflowJsons,
        IFormJsonStorageService formJsons,
        IWorkflowRepository workflows,
        IWorkflowLegacyMailboxSyncService mailboxSync,
        IWorkflowEzfbFormDataLoader formData,
        IWorkflowSubProcessService subProcesses,
        IMediator mediator,
        ILogger<WorkflowRowSubWorkflowService> logger)
    {
        _tenantContext = tenantContext;
        _workflowJsons = workflowJsons;
        _formJsons = formJsons;
        _workflows = workflows;
        _mailboxSync = mailboxSync;
        _formData = formData;
        _subProcesses = subProcesses;
        _mediator = mediator;
        _logger = logger;
    }

    public async Task<WorkflowRowSubWorkflowResult> RunAsync(
        Guid tenantId, Guid userId, Guid workflowId, Guid processId, string? blockId, CancellationToken cancellationToken = default)
    {
        var errors = new List<string>();
        int started = 0, skipped = 0;

        var workflowJson = JsonNode.Parse(await _workflowJsons.GetWorkflowJsonAsync(workflowId, cancellationToken) ?? "{}");
        var settingsList = (workflowJson?["blocks"] as JsonArray ?? [])
            .OfType<JsonObject>()
            // No block given = the request was just started: only the Start block applies.
            .Where(b => string.IsNullOrWhiteSpace(blockId)
                ? string.Equals(Str(b, "type"), "START", StringComparison.OrdinalIgnoreCase)
                : Str(b, "id") == blockId)
            .Select(b => b["settings"]?["rowSubWorkflow"] as JsonObject)
            .Where(s => s is not null && Bool(s, "enabled"))
            .Cast<JsonObject>()
            .ToList();
        if (settingsList.Count == 0)
            return new WorkflowRowSubWorkflowResult(0, 0, errors);

        var identity = await _mailboxSync.TryGetProcessFormIdentityAsync(workflowId, processId, cancellationToken);
        if (string.IsNullOrWhiteSpace(identity?.FormId) || identity?.FormEntryId is not { } entryId || entryId == Guid.Empty)
            return new WorkflowRowSubWorkflowResult(0, 0, ["The request has no saved form."]);
        var mainFormId = identity.Value.FormId!;
        var mainFields = Fields(await _formJsons.GetFormJsonAsync(mainFormId, cancellationToken));
        var values = await WorkflowFormFieldValues.ResolveAsync(_formData, mainFormId, entryId, null, null, null, cancellationToken);

        foreach (var setting in settingsList)
        {
            if (!Guid.TryParse(Str(setting, "subWorkflowId"), out var subWorkflowId))
            {
                errors.Add("No sub-workflow is chosen.");
                continue;
            }
            var tableFieldId = Str(setting, "tableFieldId");
            var mainTable = mainFields.FirstOrDefault(f => Str(f, "id") == tableFieldId);
            if (mainTable is null || !values.TryGetValue(tableFieldId!, out var tableRaw))
                continue;

            var subWorkflow = await _workflows.GetByIdAsync(subWorkflowId, cancellationToken);
            if (subWorkflow is null || string.IsNullOrWhiteSpace(subWorkflow.FormId))
            {
                errors.Add("The sub-workflow or its form was not found.");
                continue;
            }
            var subFields = Fields(await _formJsons.GetFormJsonAsync(subWorkflow.FormId, cancellationToken));

            JsonArray rows;
            try { rows = JsonNode.Parse(tableRaw) as JsonArray ?? []; }
            catch { continue; }

            var conditionColumn = Str(setting, "conditionColumnId");
            var conditionValue = Str(setting, "conditionValue")?.Trim();
            var keyColumn = Str(setting, "keyColumnId");

            foreach (var row in rows.OfType<JsonObject>())
            {
                if (!string.IsNullOrWhiteSpace(conditionColumn)
                    && !string.Equals(CellText(row[conditionColumn]), conditionValue, StringComparison.OrdinalIgnoreCase))
                    continue;

                var rowKey = (!string.IsNullOrWhiteSpace(keyColumn) ? CellText(row[keyColumn]) : null)
                    ?? CellText(row["_rowId"]);
                if (string.IsNullOrWhiteSpace(rowKey))
                {
                    errors.Add("A matching row has no key, so it was not started.");
                    continue;
                }

                try
                {
                    if (await RowStartedAsync(tenantId, processId, subWorkflowId, rowKey, cancellationToken))
                    {
                        skipped++;
                        continue;
                    }

                    var formData = BuildSubFormData(mainFields, values, mainTable, row, subFields);
                    var result = await _mediator.Send(new StartWorkflowCommand(subWorkflowId, FormDataFields: formData), cancellationToken);
                    await _subProcesses.LinkAsync(tenantId, userId,
                        new WorkflowSubProcessLinkDto(workflowId, processId, subWorkflowId, result.InstanceId), cancellationToken);
                    await SetRowKeyAsync(tenantId, result.InstanceId, rowKey, cancellationToken);
                    started++;
                }
                catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
                {
                    _logger.LogWarning(ex, "Row sub-workflow start failed for process {ProcessId}, row {RowKey}", processId, rowKey);
                    errors.Add(ex.Message);
                }
            }
        }

        return new WorkflowRowSubWorkflowResult(started, skipped, errors);
    }

    /// <summary>Sub-request form data: same-label fields copied; the same-label table gets only this row.</summary>
    private static Dictionary<string, string> BuildSubFormData(
        List<JsonObject> mainFields, IReadOnlyDictionary<string, string> values,
        JsonObject mainTable, JsonObject row, List<JsonObject> subFields)
    {
        var data = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var mainByLabel = mainFields
            .Where(f => !string.IsNullOrWhiteSpace(Str(f, "label")))
            .GroupBy(f => Str(f, "label")!.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        foreach (var sub in subFields)
        {
            var label = Str(sub, "label")?.Trim();
            var subId = Str(sub, "id");
            if (string.IsNullOrWhiteSpace(label) || string.IsNullOrWhiteSpace(subId)) continue;
            var type = Str(sub, "type")?.ToUpperInvariant();

            if ((type is "TABLE" or "DYNAMIC_TABLE") && string.Equals(label, Str(mainTable, "label")?.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                var mainCols = Columns(mainTable);
                var subRow = new JsonObject();
                foreach (var subCol in Columns(sub))
                {
                    var name = (Str(subCol, "name") ?? Str(subCol, "label"))?.Trim();
                    var mainCol = mainCols.FirstOrDefault(c =>
                        string.Equals((Str(c, "name") ?? Str(c, "label"))?.Trim(), name, StringComparison.OrdinalIgnoreCase));
                    var cell = mainCol is null ? null : row[Str(mainCol, "id") ?? ""];
                    if (cell is not null) subRow[Str(subCol, "id")!] = cell.DeepClone();
                }
                data[subId] = new JsonArray(subRow).ToJsonString();
                continue;
            }

            if (mainByLabel.TryGetValue(label, out var main)
                && values.TryGetValue(Str(main, "id") ?? "", out var value)
                && !string.IsNullOrWhiteSpace(value))
                data[subId] = value;
        }
        return data;
    }

    private async Task<bool> RowStartedAsync(Guid tenantId, Guid mainProcessId, Guid subWorkflowId, string rowKey, CancellationToken ct)
    {
        await using var connection = await OpenAsync(ct);
        await using var cmd = new NpgsqlCommand("""
            SELECT 1 FROM workflow.sub_process_links
            WHERE tenant_id = @T AND main_process_id = @M AND sub_workflow_id = @S AND row_key = @K
            LIMIT 1;
            """, connection);
        cmd.Parameters.AddWithValue("@T", tenantId);
        cmd.Parameters.AddWithValue("@M", mainProcessId);
        cmd.Parameters.AddWithValue("@S", subWorkflowId);
        cmd.Parameters.AddWithValue("@K", rowKey);
        try { return await cmd.ExecuteScalarAsync(ct) is not null; }
        catch (PostgresException ex) when (ex.SqlState == "42P01") { return false; } // no links table yet
    }

    private async Task SetRowKeyAsync(Guid tenantId, Guid subProcessId, string rowKey, CancellationToken ct)
    {
        await using var connection = await OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            "UPDATE workflow.sub_process_links SET row_key = @K WHERE tenant_id = @T AND sub_process_id = @P;", connection);
        cmd.Parameters.AddWithValue("@K", rowKey);
        cmd.Parameters.AddWithValue("@T", tenantId);
        cmd.Parameters.AddWithValue("@P", subProcessId);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>Opens the tenant DB and adds <c>row_key</c> to the links table (same DDL as scripts/postgres/Create_WorkflowSubProcessLinks.sql).</summary>
    private async Task<NpgsqlConnection> OpenAsync(CancellationToken ct)
    {
        var connection = new NpgsqlConnection(_tenantContext.ConnectionString
            ?? throw new InvalidOperationException("Tenant connection string not resolved."));
        await connection.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand("""
            DO $$ BEGIN
              IF to_regclass('workflow.sub_process_links') IS NOT NULL THEN
                ALTER TABLE workflow.sub_process_links ADD COLUMN IF NOT EXISTS row_key text NULL;
                CREATE UNIQUE INDEX IF NOT EXISTS ux_sub_process_links_row
                  ON workflow.sub_process_links (tenant_id, main_process_id, sub_workflow_id, row_key)
                  WHERE row_key IS NOT NULL;
              END IF;
            END $$;
            """, connection);
        await cmd.ExecuteNonQueryAsync(ct);
        return connection;
    }

    private static List<JsonObject> Fields(string? formJson)
    {
        try
        {
            return (JsonNode.Parse(formJson ?? "{}")?["panels"] as JsonArray ?? [])
                .OfType<JsonObject>()
                .SelectMany(p => (p["fields"] as JsonArray ?? []).OfType<JsonObject>())
                .ToList();
        }
        catch { return []; }
    }

    private static List<JsonObject> Columns(JsonObject field) =>
        (field["settings"]?["specific"]?["tableColumns"] as JsonArray ?? []).OfType<JsonObject>().ToList();

    private static string? CellText(JsonNode? node) => node switch
    {
        null => null,
        JsonValue v => v.ToString(),
        JsonObject o => CellText(o["name"] ?? o["value"] ?? o["id"]),
        JsonArray a => string.Join(",", a.Select(CellText)),
        _ => node.ToJsonString(),
    };

    private static string? Str(JsonObject? o, string key) => o?[key] is JsonValue v ? v.ToString() : null;

    private static bool Bool(JsonObject? o, string key) =>
        o?[key] is JsonValue v && (v.TryGetValue<bool>(out var b) ? b : string.Equals(v.ToString(), "true", StringComparison.OrdinalIgnoreCase));
}
