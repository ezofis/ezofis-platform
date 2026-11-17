using System.Globalization;
using System.Text.Json;

namespace SaaSApp.Workflow.Infrastructure.Services;

// Agent Builder P2-C. Shared model + text helpers of the generic output mapper. Pure code, no I/O.

/// <summary>One wFormControl row plus what the form JSON says about it. Table columns have <see cref="ParentId"/> = the table's <see cref="Id"/>.</summary>
public sealed record AgentFormControl(
    int Id,
    int ParentId,
    string JsonId,
    string Label,
    string Type,
    string? ColumnName,
    string? Name,
    bool Required = false,
    IReadOnlyList<string>? Options = null,
    /// <summary>True when the form fills the choices itself (a catalog or API source) and the list is not readable here.</summary>
    bool OptionsExternal = false);

/// <summary>Where a ticket's form row lives.</summary>
public sealed record AgentFormTarget(string FormId, Guid FormEntryId);

/// <summary>A mapped table: the inbox JSON keyed by column jsonId and the ezfb JSON keyed by column name.</summary>
public sealed record AgentMappedTable(string ControlJsonId, string Label, string? ColumnName, string Json, string EzfbJson);

/// <summary>Result of the pure mapping step (before any write).</summary>
public sealed record AgentMappedForm(
    IReadOnlyDictionary<string, string> FormData,
    IReadOnlyList<AgentMappedTable> Tables,
    string? LineItemsJson,
    IReadOnlyList<string> SkippedProtected,
    IReadOnlyList<SaaSApp.Workflow.Application.Contracts.AgentMapWarning> Warnings);

/// <summary>Everything the form writer needs for one write.</summary>
public sealed record AgentFormWriteRequest(
    Guid WorkflowId,
    Guid InstanceId,
    string FormId,
    Guid FormEntryId,
    IReadOnlyDictionary<string, string> FormData,
    IReadOnlyList<AgentMappedTable> Tables,
    string? LineItemsJson);

/// <summary>Database side of the mapper (implemented by <see cref="AgentFormWriter"/>; faked in tests).</summary>
public interface IAgentFormStore
{
    Task<IReadOnlyList<AgentFormControl>> LoadControlsAsync(string formId, CancellationToken cancellationToken = default);
    Task<string?> LoadExistingFormDataAsync(Guid workflowId, Guid instanceId, CancellationToken cancellationToken = default);
    Task<AgentFormTarget?> ResolveTargetAsync(Guid workflowId, Guid instanceId, string formId, CancellationToken cancellationToken = default);
    /// <summary>Writes through the existing ezfb/mailbox paths; returns the number of ezfb columns refreshed.</summary>
    Task<int> WriteAsync(AgentFormWriteRequest request, CancellationToken cancellationToken = default);
}

/// <summary>Warning codes carried as a <c>[code]</c> prefix in <c>AgentMapWarning.Message</c> (the contract record has no code field).</summary>
public static class AgentMapCodes
{
    public const string InvalidOption = "invalid_option";
    public const string UnknownControl = "unknown_control";
    public const string TypeMismatch = "type_mismatch";
    public const string UnknownColumn = "unknown_column";

    public static string Tag(string code, string message) => $"[{code}] {message}";

    public static string? CodeOf(SaaSApp.Workflow.Application.Contracts.AgentMapWarning warning)
    {
        var m = warning.Message;
        if (m.Length > 2 && m[0] == '[')
        {
            var end = m.IndexOf(']');
            if (end > 1)
                return m[1..end];
        }
        return null;
    }
}

internal static class AgentFormText
{
    public static string Normalize(string? value) =>
        new string((value ?? string.Empty).Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();

    public static bool IsTable(string? type) =>
        type is not null && type.Contains("TABLE", StringComparison.OrdinalIgnoreCase);

    public static bool IsCalculated(string? type) =>
        string.Equals(type, "CALCULATED", StringComparison.OrdinalIgnoreCase);

    public static bool IsSingleSelect(string? type) =>
        type is not null && (type.Equals("SINGLE_SELECT", StringComparison.OrdinalIgnoreCase)
            || type.Equals("SINGLE_CHOICE", StringComparison.OrdinalIgnoreCase)
            || type.Equals("DROPDOWN", StringComparison.OrdinalIgnoreCase));

    /// <summary>Top-level means the control is not a column of a table (a section parent is fine).</summary>
    public static IReadOnlyList<AgentFormControl> TopLevel(IReadOnlyList<AgentFormControl> controls)
    {
        var tableIds = controls.Where(c => IsTable(c.Type)).Select(c => c.Id).ToHashSet();
        return controls.Where(c => !tableIds.Contains(c.ParentId)).ToList();
    }

    public static IReadOnlyList<AgentFormControl> Children(IReadOnlyList<AgentFormControl> controls, AgentFormControl table) =>
        controls.Where(c => c.ParentId == table.Id).OrderBy(c => c.Id).ToList();

    public static string ColumnDisplayName(AgentFormControl child) =>
        !string.IsNullOrWhiteSpace(child.Name) && !string.Equals(child.Name, child.JsonId, StringComparison.OrdinalIgnoreCase)
            ? child.Name!.Trim()
            : child.Label;

    /// <summary>Adapted from FtlAgentPipelineService.IsEmptyFormValue.</summary>
    public static bool IsEmptyFormValue(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return true;
        var trimmed = value.Trim();
        return trimmed is "[]" or "{}" or "null";
    }

    /// <summary>Adapted from FtlAgentPipelineService.IsZeroFormValue.</summary>
    public static bool IsZeroFormValue(string? value) =>
        decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var number) && number == 0;

    /// <summary>Text of a JSON value as a form cell: primitives as text, primitive arrays joined, objects/object arrays as raw JSON. Null/empty -> null.</summary>
    public static string? ToText(JsonElement value)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.String:
                return string.IsNullOrWhiteSpace(value.GetString()) ? null : value.GetString();
            case JsonValueKind.Number:
                return value.GetRawText();
            case JsonValueKind.True:
                return "true";
            case JsonValueKind.False:
                return "false";
            case JsonValueKind.Array:
            {
                var parts = new List<string>();
                foreach (var item in value.EnumerateArray())
                {
                    if (item.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
                        return value.GetArrayLength() == 0 ? null : value.GetRawText();
                    var text = ToText(item);
                    if (!string.IsNullOrWhiteSpace(text))
                        parts.Add(text);
                }
                return parts.Count == 0 ? null : string.Join(", ", parts);
            }
            case JsonValueKind.Object:
                return value.GetRawText();
            default:
                return null;
        }
    }

    /// <summary>
    /// Copied from FtlAgentPipelineService.MergeQuoteFormData: existing non-empty values win, a form default of 0 gives way to the
    /// incoming value, keys in <paramref name="replaceKeys"/> (agent-owned) are replaced by a non-empty incoming value.
    /// </summary>
    public static Dictionary<string, string> MergeFormData(
        string? existingJson,
        IReadOnlyDictionary<string, string> incoming,
        IReadOnlySet<string>? replaceKeys = null)
    {
        var merged = ParseFormData(existingJson);
        foreach (var (key, value) in incoming)
        {
            if (replaceKeys is not null && replaceKeys.Contains(key) && !IsEmptyFormValue(value))
            {
                merged[key] = value;
                continue;
            }

            if (merged.TryGetValue(key, out var current) && !IsEmptyFormValue(current))
            {
                if (IsZeroFormValue(current) && !IsEmptyFormValue(value))
                    merged[key] = value;
                continue;
            }

            merged[key] = value;
        }

        return merged;
    }

    /// <summary>Existing form data overlaid with <paramref name="incoming"/> (incoming always wins; protection was applied before).</summary>
    public static Dictionary<string, string> OverlayFormData(string? existingJson, IReadOnlyDictionary<string, string> incoming)
    {
        var merged = ParseFormData(existingJson);
        foreach (var (key, value) in incoming)
            merged[key] = value;
        return merged;
    }

    public static Dictionary<string, string> ParseFormData(string? json)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(json))
            return map;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in doc.RootElement.EnumerateObject())
                    map[prop.Name] = prop.Value.ValueKind == JsonValueKind.String ? prop.Value.GetString() ?? string.Empty : prop.Value.GetRawText();
            }
        }
        catch (JsonException)
        {
        }
        return map;
    }

    /// <summary>Adapted from FtlAgentPipelineService.NonEmptyFormKeys: keys holding a real value (empty and default-zero do not count).</summary>
    public static HashSet<string> NonEmptyFormKeys(string? existingJson)
    {
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in ParseFormData(existingJson))
        {
            if (!IsEmptyFormValue(value) && !IsZeroFormValue(value))
                keys.Add(key);
        }
        return keys;
    }
}

/// <summary>Reads <c>a.b[0].c</c> paths from the run output.</summary>
internal static class AgentOutputPath
{
    public static bool TryGet(JsonElement root, string? path, out JsonElement value)
    {
        value = root;
        if (string.IsNullOrWhiteSpace(path))
            return false;
        var current = root;
        foreach (var segment in path.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = segment;
            var indexes = new List<int>();
            var bracket = segment.IndexOf('[');
            if (bracket >= 0)
            {
                name = segment[..bracket];
                foreach (var part in segment[bracket..].Split(['[', ']'], StringSplitOptions.RemoveEmptyEntries))
                {
                    if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out var idx))
                        return false;
                    indexes.Add(idx);
                }
            }

            if (name.Length > 0)
            {
                if (current.ValueKind != JsonValueKind.Object || !current.TryGetProperty(name, out current))
                    return false;
            }

            foreach (var idx in indexes)
            {
                if (current.ValueKind != JsonValueKind.Array || idx >= current.GetArrayLength())
                    return false;
                current = current[idx];
            }
        }

        value = current;
        return true;
    }
}
