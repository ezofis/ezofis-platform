using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Domain.Enums;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <inheritdoc cref="IMasterOpenRequestRefreshService"/>
/// <remarks>
/// Opt-in per field, in the form JSON: <c>settings.specific.fillValueType = "MASTER"</c> with
/// <c>masterFormId</c>, <c>masterFormColumn</c>, <c>masterFormParentColumn</c> (the field whose value picks
/// the master row) and <c>masterUpdateOpenRequests = true</c>. The master row is the one whose parent's
/// master column (and any <c>masterFormConditionColumn</c> mappings) match the request's values.
/// </remarks>
public sealed class MasterOpenRequestRefreshService : IMasterOpenRequestRefreshService
{
    private const int MaxMasterRows = 10000;

    private readonly IWorkflowRepository _workflows;
    private readonly IFormJsonStorageService _formJsons;
    private readonly IFormEntryService _entries;
    private readonly IWorkflowLegacyMailboxSyncService _mailboxSync;
    private readonly IWorkflowEzfbFormDataLoader _formData;
    private readonly ILogger<MasterOpenRequestRefreshService> _logger;

    public MasterOpenRequestRefreshService(
        IWorkflowRepository workflows,
        IFormJsonStorageService formJsons,
        IFormEntryService entries,
        IWorkflowLegacyMailboxSyncService mailboxSync,
        IWorkflowEzfbFormDataLoader formData,
        ILogger<MasterOpenRequestRefreshService> logger)
    {
        _workflows = workflows;
        _formJsons = formJsons;
        _entries = entries;
        _mailboxSync = mailboxSync;
        _formData = formData;
        _logger = logger;
    }

    public async Task<MasterOpenRequestRefreshResult> RefreshAsync(string masterFormId, CancellationToken cancellationToken = default)
    {
        int requests = 0, fields = 0;
        if (string.IsNullOrWhiteSpace(masterFormId))
            return new MasterOpenRequestRefreshResult(0, 0);

        // A table can be far larger than a master form, so its rows are looked up one by one instead of loaded.
        var isTable = SlaDataTable.TryParse(masterFormId, out _);
        var tableRows = new Dictionary<string, Dictionary<string, object?>?>(StringComparer.OrdinalIgnoreCase);
        List<Dictionary<string, object?>>? masterRows = null;
        var formCache = new Dictionary<string, List<JsonObject>>(StringComparer.OrdinalIgnoreCase);

        foreach (var workflow in await _workflows.ListAsync(cancellationToken))
        {
            var formId = workflow.FormId;
            if (string.IsNullOrWhiteSpace(formId)) continue;
            if (!formCache.TryGetValue(formId, out var allFields))
                formCache[formId] = allFields = Fields(await GetFormJsonCachedAsync(formId, cancellationToken));

            var targets = allFields.Where(f =>
            {
                var s = f["settings"]?["specific"];
                return string.Equals(Text(s?["fillValueType"]), "MASTER", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(Text(s?["masterFormId"]), masterFormId, StringComparison.OrdinalIgnoreCase)
                    && IsTrue(s?["masterUpdateOpenRequests"])
                    && !string.IsNullOrWhiteSpace(Text(s?["masterFormColumn"]));
            }).ToList();
            if (targets.Count == 0) continue;

            if (!isTable)
            {
                masterRows ??= await LoadMasterRowsAsync(masterFormId, cancellationToken);
                if (masterRows.Count == 0) break;
            }

            var open = (await _workflows.ListInstancesAsync(workflow.Id, cancellationToken))
                .Where(i => i.Status is WorkflowInstanceStatus.Pending or WorkflowInstanceStatus.Running or WorkflowInstanceStatus.Paused);
            foreach (var instance in open)
            {
                try
                {
                    var identity = await _mailboxSync.TryGetProcessFormIdentityAsync(workflow.Id, instance.Id, cancellationToken);
                    if (identity?.FormEntryId is not { } entryId || entryId == Guid.Empty) continue;
                    var values = await WorkflowFormFieldValues.ResolveAsync(_formData, formId, entryId, null, null, null, cancellationToken);

                    var updates = new Dictionary<string, JsonElement>();
                    foreach (var field in targets)
                    {
                        var conditions = MasterConditions(field, allFields, values);
                        var row = masterRows is null
                            ? await FindTableRowAsync(masterFormId, conditions, tableRows, cancellationToken)
                            : FindMasterRow(conditions, masterRows);
                        if (row is null) continue;
                        var newValue = RowValue(row, Text(field["settings"]?["specific"]?["masterFormColumn"])!);
                        if (newValue is null) continue;
                        var current = FieldValue(field, values);
                        if (string.Equals(current?.Trim(), newValue.Trim(), StringComparison.Ordinal)) continue;
                        updates[Text(field["id"])!] = JsonSerializer.SerializeToElement(newValue);
                    }
                    if (updates.Count == 0) continue;

                    var result = await _entries.UpsertEntryAsync(formId, entryId, new FormEntryUpsertRequest { Fields = updates }, cancellationToken);
                    if (result.Id == 2)
                    {
                        requests++;
                        fields += updates.Count;
                    }
                }
                catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
                {
                    _logger.LogWarning(ex, "Master refresh failed for request {ProcessId}", instance.Id);
                }
            }
        }

        if (requests > 0)
            _logger.LogInformation("Master {MasterFormId} changed: updated {Fields} field(s) on {Requests} open request(s)",
                masterFormId, fields, requests);
        return new MasterOpenRequestRefreshResult(requests, fields);
    }

    // Every entry save runs this scan, so form JSON is cached briefly (form ids are GUIDs: unique across tenants).
    private static readonly ConcurrentDictionary<string, (DateTime At, string? Json)> FormJsonCache = new(StringComparer.OrdinalIgnoreCase);
    private static readonly TimeSpan FormJsonTtl = TimeSpan.FromSeconds(60);

    private async Task<string?> GetFormJsonCachedAsync(string formId, CancellationToken ct)
    {
        if (FormJsonCache.TryGetValue(formId, out var hit) && DateTime.UtcNow - hit.At < FormJsonTtl)
            return hit.Json;
        var json = await _formJsons.GetFormJsonAsync(formId, ct);
        FormJsonCache[formId] = (DateTime.UtcNow, json);
        return json;
    }

    private async Task<List<Dictionary<string, object?>>> LoadMasterRowsAsync(string masterFormId, CancellationToken ct)
    {
        var result = await _entries.ListEntriesAsync(masterFormId,
            new FormEntryAllRequest(ItemsPerPage: MaxMasterRows, IncludeFormJson: false), ct);
        return result.Entries?.Where(e => !IsTrue(e.GetValueOrDefault("is_deleted"))).ToList() ?? [];
    }

    private async Task<Dictionary<string, object?>?> FindTableRowAsync(
        string tableId, List<(string Column, string Value)> conditions,
        Dictionary<string, Dictionary<string, object?>?> seen, CancellationToken ct)
    {
        if (conditions.Count == 0) return null;
        var key = JsonSerializer.Serialize(conditions.Select(c => new[] { c.Column, c.Value.Trim() }));
        if (seen.TryGetValue(key, out var row)) return row;
        var found = await _entries.GetEntriesByColumnAsync(tableId, conditions[0].Column, conditions[0].Value,
            conditions.Skip(1).Select(c => new FormEntryColumnFilter(ColumnName: c.Column, ColumnValue: c.Value)).ToList(), null, ct);
        return seen[key] = found.Entries is { Count: 1 } one ? one[0] : null; // ambiguous or missing: leave the request alone
    }

    /// <summary>What picks the master row: the parent field's value and the field's condition mappings. Empty when nothing is chosen.</summary>
    private static List<(string Column, string Value)> MasterConditions(
        JsonObject field, List<JsonObject> allFields, IReadOnlyDictionary<string, string> values)
    {
        var specific = field["settings"]?["specific"];
        var conditions = new List<(string Column, string Value)>();

        var parentId = Text(specific?["masterFormParentColumn"])?.Trim();
        if (!string.IsNullOrWhiteSpace(parentId))
        {
            var parent = allFields.FirstOrDefault(f => Text(f["id"]) == parentId
                || string.Equals(Text(f["label"])?.Trim(), parentId, StringComparison.OrdinalIgnoreCase));
            var parentValue = parent is null ? null : FieldValue(parent, values);
            if (string.IsNullOrWhiteSpace(parentValue)) return []; // no key chosen on the request
            var parentColumn = Text(parent!["settings"]?["specific"]?["masterFormColumn"]) ?? Text(parent["label"]);
            if (!string.IsNullOrWhiteSpace(parentColumn)) conditions.Add((parentColumn, parentValue));
        }

        foreach (var map in specific?["masterFormConditionColumn"] as JsonArray ?? [])
        {
            var masterColumn = Text(map?["masterColumn"]);
            var source = Text(map?["formField"]) ?? Text(map?["formColumn"]);
            if (string.IsNullOrWhiteSpace(masterColumn) || string.IsNullOrWhiteSpace(source)) continue;
            var sourceField = allFields.FirstOrDefault(f => Text(f["id"]) == source
                || string.Equals(Text(f["label"])?.Trim(), source, StringComparison.OrdinalIgnoreCase));
            var value = sourceField is null ? values.GetValueOrDefault(source) : FieldValue(sourceField, values);
            if (!string.IsNullOrWhiteSpace(value)) conditions.Add((masterColumn, value));
        }

        return conditions;
    }

    private static Dictionary<string, object?>? FindMasterRow(
        List<(string Column, string Value)> conditions, List<Dictionary<string, object?>> masterRows)
    {
        if (conditions.Count == 0) return null;
        var matches = masterRows.Where(r => conditions.All(c =>
            string.Equals(RowValue(r, c.Column)?.Trim(), c.Value.Trim(), StringComparison.OrdinalIgnoreCase))).Take(2).ToList();
        return matches.Count == 1 ? matches[0] : null; // ambiguous or missing: leave the request alone
    }

    private static string? FieldValue(JsonObject field, IReadOnlyDictionary<string, string> values)
    {
        var id = Text(field["id"]);
        if (id is not null && values.TryGetValue(id, out var byId)) return byId;
        var label = Text(field["label"])?.Trim();
        return label is not null && values.TryGetValue(label, out var byLabel) ? byLabel : null;
    }

    private static string? RowValue(Dictionary<string, object?> row, string column)
    {
        if (row.TryGetValue(column, out var v) || row.TryGetValue(column.Replace(' ', '_'), out v))
            return v switch
            {
                null => null,
                bool b => b ? "true" : "false",
                JsonElement e => e.ValueKind switch
                {
                    JsonValueKind.String => e.GetString(),
                    JsonValueKind.Null or JsonValueKind.Undefined => null,
                    _ => e.GetRawText()
                },
                _ => Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)
            };
        return null;
    }

    private static bool IsTrue(object? value) => value switch
    {
        null => false,
        bool b => b,
        JsonValue v when v.TryGetValue<bool>(out var b) => b,
        JsonNode n => string.Equals(n.ToString(), "true", StringComparison.OrdinalIgnoreCase),
        JsonElement e => e.ValueKind == JsonValueKind.True
            || (e.ValueKind == JsonValueKind.String && string.Equals(e.GetString(), "true", StringComparison.OrdinalIgnoreCase)),
        _ => string.Equals(value.ToString(), "true", StringComparison.OrdinalIgnoreCase)
    };

    private static string? Text(JsonNode? node) => node switch
    {
        null => null,
        JsonValue v => v.ToString(),
        _ => node.ToJsonString()
    };

    private static List<JsonObject> Fields(string? formJson)
    {
        try
        {
            var options = new JsonNodeOptions { PropertyNameCaseInsensitive = true };
            var root = JsonNode.Parse(formJson ?? "{}", options);
            if (root is JsonValue v && v.TryGetValue<string>(out var inner))
                root = JsonNode.Parse(inner, options);
            return (root?["panels"] as JsonArray ?? [])
                .OfType<JsonObject>()
                .SelectMany(p => (p["fields"] as JsonArray ?? []).OfType<JsonObject>())
                .ToList();
        }
        catch { return []; }
    }
}
