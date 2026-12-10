using System.Globalization;
using System.Text.Json;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>One form connected to a multi-form workflow (<c>settings.general.multiForm.forms[]</c>).</summary>
/// <param name="FormId">Form id as the designer stores it (GUID string or legacy number).</param>
/// <param name="Required">True = every requester fills it; false = the requester picks it only if it applies.</param>
public sealed record WorkflowMultiFormItem(string FormId, bool Required);

/// <summary>
/// Multi-form settings of a workflow (<c>settings.general.multiForm</c>). Workflows saved before this
/// feature have no such object and read as <see cref="Disabled"/>, so they keep the one-form behaviour.
/// </summary>
/// <param name="Enabled">The workflow uses more than one form.</param>
/// <param name="Forms">Connected forms in tab order.</param>
/// <param name="FillAll">True = the requester fills every form; false = the requester picks the optional forms.</param>
/// <param name="SingleChoice">The requester can pick only one optional form.</param>
/// <param name="MaxPick">Most optional forms the requester can pick (custom number); null = no limit.</param>
public sealed record WorkflowMultiFormSettings(
    bool Enabled,
    IReadOnlyList<WorkflowMultiFormItem> Forms,
    bool FillAll,
    bool SingleChoice,
    int? MaxPick)
{
    public static readonly WorkflowMultiFormSettings Disabled = new(false, [], false, false, null);

    public bool Contains(string? formId) =>
        !string.IsNullOrWhiteSpace(formId) && Forms.Any(f => WorkflowMultiForm.SameId(f.FormId, formId));

    /// <summary>Most optional forms one request may pick, after the single-choice setting.</summary>
    public int? EffectiveMaxPick => FillAll ? null : SingleChoice ? 1 : MaxPick;
}

/// <summary>What a stage's users can do with one connected form (<c>block.settings.formAccess[]</c>).</summary>
public enum WorkflowFormAccessLevel
{
    Edit,
    View,
    Hidden,
}

/// <param name="ShowWhenNotFilled">The form appears empty when the requester didn't fill it (with Edit, the stage can fill it).</param>
/// <param name="MustComplete">The stage can't approve until the form's required fields are filled (Edit only).</param>
public sealed record WorkflowStageFormAccess(
    string FormId,
    WorkflowFormAccessLevel Access,
    bool ShowWhenNotFilled,
    bool MustComplete);

/// <summary>"By forms filled" condition (<c>block.settings.formConditions</c>, with <c>conditionMode = FORMS</c>).</summary>
/// <param name="MatchAll">ALL of the forms (true) or ANY of them (false).</param>
/// <param name="WhenFilled">True = "is filled"; false = "is not filled".</param>
public sealed record WorkflowFormsCondition(bool MatchAll, bool WhenFilled, IReadOnlyList<string> FormIds);

/// <summary>Reads and checks the multi-form parts of the designer workflow JSON.</summary>
public static class WorkflowMultiForm
{
    public const string ConditionModeForms = "FORMS";

    /// <summary>Form ids are GUID strings or legacy numbers; compare them as trimmed, case-insensitive text.</summary>
    public static bool SameId(string? left, string? right) =>
        !string.IsNullOrWhiteSpace(left)
        && !string.IsNullOrWhiteSpace(right)
        && string.Equals(left.Trim(), right.Trim(), StringComparison.OrdinalIgnoreCase);

    /// <summary>Multi-form settings of a saved workflow; <see cref="WorkflowMultiFormSettings.Disabled"/> when absent or unreadable.</summary>
    public static WorkflowMultiFormSettings ReadSettings(string? workflowJson)
    {
        if (string.IsNullOrWhiteSpace(workflowJson))
            return WorkflowMultiFormSettings.Disabled;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !WorkflowEndSyncJson.TryGetObject(doc.RootElement, out var settings, "settings", "Settings")
                || !WorkflowEndSyncJson.TryGetObject(settings, out var general, "general", "General")
                || !WorkflowEndSyncJson.TryGetObject(general, out var multi, "multiForm", "MultiForm"))
                return WorkflowMultiFormSettings.Disabled;
            return ParseSettings(multi);
        }
        catch (JsonException)
        {
            return WorkflowMultiFormSettings.Disabled;
        }
    }

    internal static WorkflowMultiFormSettings ParseSettings(JsonElement multi)
    {
        var forms = new List<WorkflowMultiFormItem>();
        if (WorkflowEndSyncJson.TryGetArray(multi, out var formArray, "forms", "Forms"))
        {
            foreach (var item in formArray.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object)
                    continue;
                var id = ReadId(item, "formId", "FormId", "id");
                if (id == null || forms.Any(f => SameId(f.FormId, id)))
                    continue;
                forms.Add(new WorkflowMultiFormItem(id, WorkflowEndSyncJson.ReadBool(item, "required", "Required") ?? false));
            }
        }

        // The first form is the main form: every request fills it (title and preview come from it).
        if (forms.Count > 0 && !forms[0].Required)
            forms[0] = forms[0] with { Required = true };

        var enabled = (WorkflowEndSyncJson.ReadBool(multi, "enabled", "Enabled") ?? false) && forms.Count > 0;
        var fillAll = string.Equals(
            WorkflowEndSyncJson.ReadString(multi, "initiateRule", "InitiateRule"), "ALL", StringComparison.OrdinalIgnoreCase);
        var single = string.Equals(
            WorkflowEndSyncJson.ReadString(multi, "pickMode", "PickMode"), "SINGLE", StringComparison.OrdinalIgnoreCase);
        int? maxPick = ReadInt(multi, "maxPick", "MaxPick") is { } m && m > 0 ? m : null;

        return new WorkflowMultiFormSettings(enabled, forms, fillAll, single, maxPick);
    }

    /// <summary>
    /// Checks the forms a requester filled on a new request. Returns the error text, or null when the
    /// choice is allowed. <paramref name="filledFormIds"/> are the forms sent as filled.
    /// </summary>
    public static string? ValidateStartSelection(WorkflowMultiFormSettings settings, IReadOnlyCollection<string> filledFormIds)
    {
        if (!settings.Enabled)
            return null;

        foreach (var id in filledFormIds)
        {
            if (!settings.Contains(id))
                return $"Form {id} is not connected to this workflow.";
        }

        bool IsFilled(WorkflowMultiFormItem f) => filledFormIds.Any(id => SameId(id, f.FormId));

        if (settings.FillAll)
        {
            return settings.Forms.All(IsFilled) ? null : "Fill every form in this workflow before you submit.";
        }

        if (settings.Forms.Any(f => f.Required && !IsFilled(f)))
            return "Fill every form marked Must fill before you submit.";

        var optional = settings.Forms.Where(f => !f.Required).ToList();
        if (optional.Count == 0)
            return null;

        var picked = optional.Count(IsFilled);
        if (picked == 0)
            return settings.SingleChoice ? "Pick one form before you submit." : "Pick at least one form before you submit.";
        if (settings.EffectiveMaxPick is { } max && picked > max)
            return max == 1 ? "You can pick only one form." : $"You can pick up to {max} forms.";
        return null;
    }

    /// <summary>Form access of one stage block; empty when the block has none set.</summary>
    public static IReadOnlyList<WorkflowStageFormAccess> ReadStageAccess(string? workflowJson, string blockId, string? stepName = null)
    {
        if (!TryFindBlockSettings(workflowJson, blockId, stepName, out var json))
            return [];
        try
        {
            using var doc = JsonDocument.Parse(json!);
            return ParseStageAccess(doc.RootElement);
        }
        catch (JsonException)
        {
            return [];
        }
    }

    internal static IReadOnlyList<WorkflowStageFormAccess> ParseStageAccess(JsonElement settings)
    {
        var list = new List<WorkflowStageFormAccess>();
        if (!WorkflowEndSyncJson.TryGetArray(settings, out var array, "formAccess", "FormAccess"))
            return list;
        foreach (var item in array.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object || ReadId(item, "formId", "FormId") is not { } id)
                continue;
            var access = (WorkflowEndSyncJson.ReadString(item, "access", "Access") ?? "").Trim().ToUpperInvariant() switch
            {
                "EDIT" => WorkflowFormAccessLevel.Edit,
                "HIDDEN" => WorkflowFormAccessLevel.Hidden,
                _ => WorkflowFormAccessLevel.View,
            };
            var show = string.Equals(
                WorkflowEndSyncJson.ReadString(item, "whenNotFilled", "WhenNotFilled"), "SHOW", StringComparison.OrdinalIgnoreCase);
            var must = access == WorkflowFormAccessLevel.Edit
                && (WorkflowEndSyncJson.ReadBool(item, "mustComplete", "MustComplete") ?? false);
            list.Add(new WorkflowStageFormAccess(id, access, show, must));
        }

        return list;
    }

    /// <summary>
    /// Access a stage has to one form. A form the stage didn't set is View when the requester filled it,
    /// else Hidden, so a stage never edits a form unless the designer allowed it.
    /// </summary>
    public static WorkflowStageFormAccess AccessFor(IReadOnlyList<WorkflowStageFormAccess> stageAccess, string formId) =>
        stageAccess.FirstOrDefault(a => SameId(a.FormId, formId))
        ?? new WorkflowStageFormAccess(formId, WorkflowFormAccessLevel.View, false, false);

    /// <summary>Reads a "By forms filled" condition; false when the block is another kind of condition.</summary>
    public static bool TryReadFormsCondition(string? workflowJson, string blockId, out WorkflowFormsCondition? condition, string? stepName = null)
    {
        condition = null;
        if (!TryFindBlockSettings(workflowJson, blockId, stepName, out var json))
            return false;
        try
        {
            using var doc = JsonDocument.Parse(json!);
            condition = ParseFormsCondition(doc.RootElement);
            return condition != null;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    internal static WorkflowFormsCondition? ParseFormsCondition(JsonElement settings)
    {
        if (!string.Equals(
                WorkflowEndSyncJson.ReadString(settings, "conditionMode", "ConditionMode"), ConditionModeForms,
                StringComparison.OrdinalIgnoreCase))
            return null;

        var ids = new List<string>();
        var matchAll = false;
        var whenFilled = true;
        if (WorkflowEndSyncJson.TryGetObject(settings, out var fc, "formConditions", "FormConditions"))
        {
            matchAll = string.Equals(WorkflowEndSyncJson.ReadString(fc, "combine", "Combine"), "ALL", StringComparison.OrdinalIgnoreCase);
            whenFilled = !string.Equals(
                WorkflowEndSyncJson.ReadString(fc, "operator", "Operator"), "NOT_FILLED", StringComparison.OrdinalIgnoreCase);
            if (WorkflowEndSyncJson.TryGetArray(fc, out var forms, "forms", "Forms"))
            {
                foreach (var f in forms.EnumerateArray())
                {
                    var id = f.ValueKind switch
                    {
                        JsonValueKind.String => f.GetString(),
                        JsonValueKind.Number => f.GetRawText(),
                        _ => null,
                    };
                    if (!string.IsNullOrWhiteSpace(id) && !ids.Any(x => SameId(x, id)))
                        ids.Add(id.Trim());
                }
            }
        }

        return new WorkflowFormsCondition(matchAll, whenFilled, ids);
    }

    /// <summary>Checks a "By forms filled" condition against the forms filled on the request.</summary>
    public static WorkflowConditionOutcome EvaluateFormsCondition(
        WorkflowFormsCondition condition,
        IReadOnlyCollection<string> filledFormIds,
        Func<string, string>? formName = null)
    {
        if (condition.FormIds.Count == 0)
            throw new WorkflowConditionConfigException("pick at least one form in the condition.");

        string Name(string id) => formName?.Invoke(id) is { Length: > 0 } n ? n : id;

        var results = condition.FormIds
            .Select(id =>
            {
                var filled = filledFormIds.Any(f => SameId(f, id));
                var pass = condition.WhenFilled ? filled : !filled;
                return (Pass: pass, Text: $"{Name(id)} {(filled ? "is filled" : "is not filled")}");
            })
            .ToList();

        var satisfied = condition.MatchAll ? results.All(r => r.Pass) : results.Any(r => r.Pass);
        var joiner = condition.MatchAll ? " AND " : " OR ";
        return new WorkflowConditionOutcome(satisfied, string.Join(joiner, results.Select(r => r.Text)));
    }

    private static bool TryFindBlockSettings(string? workflowJson, string blockId, string? stepName, out string? settingsJson)
    {
        settingsJson = null;
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(blockId))
            return false;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !WorkflowEndSyncJson.TryGetArray(doc.RootElement, out var blocks, "Blocks", "blocks"))
                return false;
            foreach (var block in blocks.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object || !WorkflowEndSyncJson.BlockMatches(block, blockId, stepName))
                    continue;
                if (!WorkflowEndSyncJson.TryGetObject(block, out var settings, "Settings", "settings")
                    && !WorkflowEndSyncJson.TryGetObject(block, out settings, "data", "Data"))
                    return false;
                settingsJson = settings.GetRawText();
                return true;
            }
        }
        catch (JsonException)
        {
        }

        return false;
    }

    private static string? ReadId(JsonElement obj, params string[] names)
    {
        foreach (var name in names)
        {
            if (!obj.TryGetProperty(name, out var el))
                continue;
            var text = el.ValueKind switch
            {
                JsonValueKind.String => el.GetString(),
                JsonValueKind.Number => el.GetRawText(),
                _ => null,
            };
            if (!string.IsNullOrWhiteSpace(text) && text.Trim() != "0")
                return text.Trim();
        }

        return null;
    }

    private static int? ReadInt(JsonElement obj, params string[] names)
    {
        foreach (var name in names)
        {
            if (!obj.TryGetProperty(name, out var el))
                continue;
            if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var n))
                return n;
            if (el.ValueKind == JsonValueKind.String
                && int.TryParse(el.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out n))
                return n;
        }

        return null;
    }
}

/// <summary>The forms a requester filled on a new request don't match the workflow's multi-form settings.</summary>
public sealed class WorkflowMultiFormSelectionException(string message) : Exception(message);
