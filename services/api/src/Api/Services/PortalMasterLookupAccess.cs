using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Forms;

namespace SaaSApp.Api.Services;

/// <summary>
/// What a portal visitor (ExternalUser) may read from a master form through
/// <c>POST /api/form/{id}/entry/by-column</c>: only master forms that a portal workflow's form
/// links to (start block "Portal Users" on), only the master columns that form uses, and never
/// password-like columns. Null scope = the visitor may not read this form at all.
/// </summary>
public interface IPortalMasterLookupAccess
{
    Task<PortalMasterLookupScope?> GetScopeAsync(string masterFormId, CancellationToken cancellationToken = default);
}

/// <summary>The master form's fields a portal visitor may read, matched by every key a caller may send.</summary>
public sealed class PortalMasterLookupScope
{
    private readonly IReadOnlyList<FormFieldLabel> _allowed;

    public PortalMasterLookupScope(IReadOnlyList<FormFieldLabel> allowed)
    {
        _allowed = allowed;
        AllowedColumns = allowed
            .Select(f => f.ColumnName)
            .Where(c => !string.IsNullOrWhiteSpace(c))
            .Select(c => c!)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>Physical (ezfb) columns the visitor may see.</summary>
    public IReadOnlySet<string> AllowedColumns { get; }

    /// <summary>True when the key (jsonId, label, or physical column) names an allowed field.</summary>
    public bool Allows(string? key)
    {
        if (string.IsNullOrWhiteSpace(key))
            return false;
        var k = key.Trim();
        var underscored = string.Join('_', k.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return _allowed.Any(f =>
            string.Equals(f.JsonId, k, StringComparison.Ordinal)
            || string.Equals(f.Label?.Trim(), k, StringComparison.OrdinalIgnoreCase)
            || string.Equals(f.ColumnName, k, StringComparison.OrdinalIgnoreCase)
            || string.Equals(f.ColumnName, underscored, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>A copy of each row with only allowed columns (plus <c>item_id</c>).</summary>
    public IReadOnlyList<Dictionary<string, object?>> Trim(IReadOnlyList<Dictionary<string, object?>> rows) =>
        rows.Select(row => row
                .Where(p => p.Key.Equals("item_id", StringComparison.OrdinalIgnoreCase)
                            || AllowedColumns.Contains(p.Key))
                .ToDictionary(p => p.Key, p => p.Value, StringComparer.OrdinalIgnoreCase))
            .ToList();
}

public sealed class PortalMasterLookupAccess : IPortalMasterLookupAccess
{
    private static readonly TimeSpan CacheFor = TimeSpan.FromMinutes(2);

    private readonly ITenantContext _tenantContext;
    private readonly IWorkflowJsonStorageService _workflowJson;
    private readonly IFormService _forms;
    private readonly IFormEntryService _formEntries;
    private readonly IMemoryCache _cache;
    private readonly ILogger<PortalMasterLookupAccess> _logger;

    public PortalMasterLookupAccess(
        ITenantContext tenantContext,
        IWorkflowJsonStorageService workflowJson,
        IFormService forms,
        IFormEntryService formEntries,
        IMemoryCache cache,
        ILogger<PortalMasterLookupAccess> logger)
    {
        _tenantContext = tenantContext;
        _workflowJson = workflowJson;
        _forms = forms;
        _formEntries = formEntries;
        _cache = cache;
        _logger = logger;
    }

    public async Task<PortalMasterLookupScope?> GetScopeAsync(string masterFormId, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(masterFormId) || _tenantContext.TenantId is not Guid tenantId)
            return null;

        var key = $"portal-master-lookup:{tenantId}:{masterFormId.Trim().ToLowerInvariant()}";
        if (_cache.TryGetValue(key, out PortalMasterLookupScope? cached))
            return cached;

        var scope = await BuildScopeAsync(masterFormId.Trim(), cancellationToken);
        _cache.Set(key, scope, CacheFor);
        return scope;
    }

    private async Task<PortalMasterLookupScope?> BuildScopeAsync(string masterFormId, CancellationToken cancellationToken)
    {
        var usedJsonIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var formId in await GetPortalWorkflowFormIdsAsync(cancellationToken))
        {
            var form = await _forms.GetByIdAsync(formId, cancellationToken);
            if (form?.FormJson is JsonElement json)
                CollectMasterColumns(json, masterFormId, usedJsonIds);
        }
        if (usedJsonIds.Count == 0)
            return null;

        var fields = await _formEntries.GetFieldLabelsAsync(masterFormId, cancellationToken);
        var allowed = fields
            .Where(f => usedJsonIds.Contains(f.JsonId) && !LooksLikePassword(f))
            .ToList();
        return allowed.Count == 0 ? null : new PortalMasterLookupScope(allowed);
    }

    /// <summary>Forms of workflows whose start block lets portal visitors start them (V6 "Portal Users").</summary>
    private async Task<List<string>> GetPortalWorkflowFormIdsAsync(CancellationToken cancellationToken)
    {
        var formIds = new List<string>();
        var connectionString = _tenantContext.ConnectionString;
        if (string.IsNullOrEmpty(connectionString))
            return formIds;

        var workflows = new List<(Guid Id, string? FormId)>();
        try
        {
            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync(cancellationToken);
            await using var command = new NpgsqlCommand(
                """SELECT "Id", "FormId" FROM workflow."Workflows" WHERE "IsDeleted" = false""", connection);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                workflows.Add((reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetString(1)));
        }
        catch (PostgresException ex)
        {
            _logger.LogWarning(ex, "Portal master lookup: could not list workflows.");
            return formIds;
        }

        foreach (var (id, dbFormId) in workflows)
        {
            var raw = await _workflowJson.GetWorkflowJsonAsync(id, cancellationToken);
            if (string.IsNullOrWhiteSpace(raw))
                continue;
            try
            {
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Object
                    && root.TryGetProperty("workflowJson", out var wrapped)
                    && wrapped.ValueKind == JsonValueKind.Object)
                    root = wrapped;
                if (!StartAllowsPortalUsers(root))
                    continue;
                var formId = dbFormId;
                if (string.IsNullOrWhiteSpace(formId)
                    && root.TryGetProperty("settings", out var settings)
                    && settings.TryGetProperty("general", out var general)
                    && general.TryGetProperty("initiateUsing", out var initiate)
                    && initiate.TryGetProperty("formId", out var fid))
                    formId = fid.ValueKind == JsonValueKind.String ? fid.GetString() : fid.GetRawText();
                if (!string.IsNullOrWhiteSpace(formId) && formId != "0")
                    formIds.Add(formId);
            }
            catch (JsonException)
            {
                // skip unreadable workflow JSON
            }
        }
        return formIds;
    }

    private static bool StartAllowsPortalUsers(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("blocks", out var blocks)
            || blocks.ValueKind != JsonValueKind.Array)
            return false;
        foreach (var block in blocks.EnumerateArray())
        {
            if (block.TryGetProperty("type", out var type)
                && string.Equals(type.GetString(), "START", StringComparison.OrdinalIgnoreCase)
                && block.TryGetProperty("settings", out var settings)
                && settings.ValueKind == JsonValueKind.Object
                && settings.TryGetProperty("allowPortalUsers", out var flag)
                && flag.ValueKind == JsonValueKind.True)
                return true;
        }
        return false;
    }

    /// <summary>
    /// Master columns (master-form jsonIds) the form reads from <paramref name="masterFormId"/>: every field or
    /// table column whose <c>settings.specific.masterFormId</c> is that form.
    /// </summary>
    internal static void CollectMasterColumns(JsonElement node, string masterFormId, HashSet<string> into)
    {
        switch (node.ValueKind)
        {
            case JsonValueKind.Object:
                if (node.TryGetProperty("settings", out var settings)
                    && settings.ValueKind == JsonValueKind.Object
                    && settings.TryGetProperty("specific", out var specific)
                    && specific.ValueKind == JsonValueKind.Object
                    && specific.TryGetProperty("masterFormId", out var mf)
                    && SameId(mf, masterFormId))
                {
                    AddString(specific, "masterFormColumn", into);
                    AddString(specific, "masterTableColumn", into);
                    AddFromList(specific, "masterFormTableColumns", "masterColumn", into);
                    AddFromList(specific, "masterFormConditionColumn", "masterColumn", into);
                }
                foreach (var property in node.EnumerateObject())
                    CollectMasterColumns(property.Value, masterFormId, into);
                break;
            case JsonValueKind.Array:
                foreach (var item in node.EnumerateArray())
                    CollectMasterColumns(item, masterFormId, into);
                break;
        }
    }

    private static bool SameId(JsonElement value, string id)
    {
        var text = value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText();
        return !string.IsNullOrWhiteSpace(text)
               && string.Equals(text.Trim(), id, StringComparison.OrdinalIgnoreCase);
    }

    private static void AddString(JsonElement obj, string name, HashSet<string> into)
    {
        if (obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(v.GetString()))
            into.Add(v.GetString()!.Trim());
    }

    private static void AddFromList(JsonElement obj, string listName, string itemName, HashSet<string> into)
    {
        if (!obj.TryGetProperty(listName, out var list) || list.ValueKind != JsonValueKind.Array)
            return;
        foreach (var item in list.EnumerateArray())
            if (item.ValueKind == JsonValueKind.Object)
                AddString(item, itemName, into);
    }

    private static bool LooksLikePassword(FormFieldLabel field) =>
        new[] { field.JsonId, field.Label, field.ColumnName, field.Type }
            .Any(s => s?.Contains("password", StringComparison.OrdinalIgnoreCase) == true);
}
