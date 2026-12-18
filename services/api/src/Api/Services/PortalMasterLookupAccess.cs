using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;
using SaaSApp.Api.Services.Portals;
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

    public PortalMasterLookupScope(IReadOnlyList<FormFieldLabel> allowed, string? ownerColumn = null)
    {
        _allowed = allowed;
        OwnerColumn = string.IsNullOrWhiteSpace(ownerColumn) ? null : ownerColumn;
        AllowedColumns = allowed
            .Select(f => f.ColumnName)
            .Where(c => !string.IsNullOrWhiteSpace(c))
            .Select(c => c!)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Set when a portal signs in with this master form (Master Login): the physical column that
    /// holds the visitor's login (their email). Every read is then limited to the visitor's own rows.
    /// </summary>
    public string? OwnerColumn { get; }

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

    /// <summary>The fields named by key or label, never password-like ones; null when none is left.</summary>
    public static PortalMasterLookupScope? ForColumns(IReadOnlyList<FormFieldLabel> fields, IReadOnlySet<string> columns)
    {
        var allowed = fields
            .Where(f => (columns.Contains(f.JsonId) || (f.Label != null && columns.Contains(f.Label.Trim())))
                && !PortalMasterLookupAccess.LooksLikePassword(f))
            .ToList();
        return allowed.Count == 0 ? null : new PortalMasterLookupScope(allowed);
    }

    /// <summary>A table's field list with only the allowed columns.</summary>
    public JsonElement? TrimFields(JsonElement? formJson)
    {
        if (formJson is not { } json || JsonNode.Parse(json.GetRawText()) is not { } root)
            return formJson;
        foreach (var panel in (root["panels"] as JsonArray ?? []).OfType<JsonObject>())
        {
            if (panel["fields"] is JsonArray fields)
                panel["fields"] = new JsonArray(fields.Where(f => Allows(f?["id"]?.GetValue<string>())).Select(f => f!.DeepClone()).ToArray());
        }

        return JsonSerializer.SerializeToElement(root);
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
    private readonly IPortalRecords _portals;
    private readonly ILogger<PortalMasterLookupAccess> _logger;

    public PortalMasterLookupAccess(
        ITenantContext tenantContext,
        IWorkflowJsonStorageService workflowJson,
        IFormService forms,
        IFormEntryService formEntries,
        IMemoryCache cache,
        IPortalRecords portals,
        ILogger<PortalMasterLookupAccess> logger)
    {
        _portals = portals;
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

        var scope = await BuildScopeAsync(tenantId, masterFormId.Trim(), cancellationToken);
        _cache.Set(key, scope, CacheFor);
        return scope;
    }

    private async Task<PortalMasterLookupScope?> BuildScopeAsync(Guid tenantId, string masterFormId, CancellationToken cancellationToken)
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
        if (allowed.Count == 0)
            return null;

        var loginFieldId = await GetPortalLoginUsernameFieldAsync(tenantId, masterFormId, cancellationToken);
        var ownerColumn = loginFieldId == null
            ? null
            : fields.FirstOrDefault(f => string.Equals(f.JsonId, loginFieldId, StringComparison.Ordinal))?.ColumnName;
        return new PortalMasterLookupScope(allowed, ownerColumn);
    }

    /// <summary>
    /// The username field (master-form jsonId) of a tenant portal that signs in with
    /// <paramref name="masterFormId"/> through Master Login, or null when no portal does.
    /// </summary>
    private async Task<string?> GetPortalLoginUsernameFieldAsync(
        Guid tenantId, string masterFormId, CancellationToken cancellationToken)
    {
        IReadOnlyList<string> snapshots;
        try
        {
            snapshots = await _portals.GetTenantJsonAsync(tenantId, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Portal master lookup: could not read portal settings.");
            return null;
        }

        foreach (var json in snapshots)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var found = FindLoginUsernameField(doc.RootElement, masterFormId);
                if (found != null)
                    return found;
            }
            catch (JsonException)
            {
                // skip unreadable portal JSON
            }
        }
        return null;
    }

    private static string? FindLoginUsernameField(JsonElement element, string masterFormId)
    {
        if (element.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in element.EnumerateArray())
            {
                var found = FindLoginUsernameField(item, masterFormId);
                if (found != null)
                    return found;
            }
            return null;
        }
        if (element.ValueKind != JsonValueKind.Object)
            return null;

        if (element.TryGetProperty("settingsJson", out var settings))
        {
            var deleted = element.TryGetProperty("isDeleted", out var d) && d.ValueKind == JsonValueKind.True;
            var parsed = settings;
            JsonDocument? owned = null;
            try
            {
                if (settings.ValueKind == JsonValueKind.String)
                {
                    owned = JsonDocument.Parse(settings.GetString() ?? "{}");
                    parsed = owned.RootElement;
                }
                if (!deleted
                    && parsed.ValueKind == JsonValueKind.Object
                    && parsed.TryGetProperty("authentication", out var auth)
                    && auth.ValueKind == JsonValueKind.Object
                    && auth.TryGetProperty("loginType", out var lt)
                    && string.Equals(lt.GetString(), "MASTER_LOGIN", StringComparison.OrdinalIgnoreCase)
                    && auth.TryGetProperty("formId", out var fid)
                    && string.Equals(fid.ToString(), masterFormId, StringComparison.OrdinalIgnoreCase)
                    && auth.TryGetProperty("usernameField", out var uf))
                {
                    var field = uf.ValueKind == JsonValueKind.Array
                        ? uf.EnumerateArray().Select(x => x.ToString()).FirstOrDefault(x => !string.IsNullOrWhiteSpace(x))
                        : uf.ToString();
                    if (!string.IsNullOrWhiteSpace(field))
                        return field;
                }
            }
            catch (JsonException)
            {
            }
            finally
            {
                owned?.Dispose();
            }
        }

        foreach (var prop in element.EnumerateObject())
        {
            if (prop.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
            {
                var found = FindLoginUsernameField(prop.Value, masterFormId);
                if (found != null)
                    return found;
            }
        }
        return null;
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

    internal static bool StartAllowsPortalUsers(JsonElement root)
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

    internal static bool LooksLikePassword(FormFieldLabel field) =>
        new[] { field.JsonId, field.Label, field.ColumnName, field.Type }
            .Any(s => s?.Contains("password", StringComparison.OrdinalIgnoreCase) == true);
}
