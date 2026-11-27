using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Workflows;

namespace SaaSApp.Api.Services.Requests;

/// <summary>A connection (designer rule) leaving a step: the action that takes it, where it goes and what the web app asks first.</summary>
public sealed record RequestWayOut(
    string Action,
    string? ToBlockId,
    string? ToStep,
    string? ToType,
    IReadOnlyList<string> UserIds,
    IReadOnlyList<string> GroupIds,
    bool AsksPassword,
    bool AsksRemarks,
    bool AsksSignature,
    bool AsksConfirm)
{
    /// <summary>The request finishes on this way out (an END block).</summary>
    public bool Ends => string.Equals(ToType, "END", StringComparison.OrdinalIgnoreCase);
}

/// <summary>
/// Reads the rules a request follows from the stored workflow design JSON (blocks and connections) and the form design JSON.
/// Pure functions (no database), shared by the "what happens next" read (N-10), the password rule for key calls (N-07) and
/// the field edit rules (N-09). They mirror the web app: <c>ActionPrompts.getActionPromptNeeds</c> (connection prompts) and
/// <c>stageFormAccess.ts</c> / <c>fieldRendering.isFieldReadOnly</c> (who may edit which field).
/// </summary>
public static class RequestDesignRules
{
    /// <summary>The design root; older saves wrap it in <c>workflowJson</c>.</summary>
    public static JsonObject? Root(string? workflowJson)
    {
        if (string.IsNullOrWhiteSpace(workflowJson))
            return null;
        try
        {
            var node = JsonNode.Parse(workflowJson) as JsonObject;
            if (node?["workflowJson"] is JsonObject wrapped)
                node = wrapped;
            return node;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static JsonObject? Block(JsonObject? root, string? blockId)
    {
        if (root is null || string.IsNullOrWhiteSpace(blockId))
            return null;
        foreach (var block in Array(root, "blocks").OfType<JsonObject>())
        {
            if (string.Equals(Str(block, "id"), blockId.Trim(), StringComparison.OrdinalIgnoreCase))
                return block;
        }
        return null;
    }

    public static JsonObject? Settings(JsonObject? block) => block?["settings"] as JsonObject;

    /// <summary>The step's display name: its label, else its type.</summary>
    public static string? StepName(JsonObject? block) =>
        Str(Settings(block), "label") ?? Str(block, "type");

    /// <summary>Every connection that leaves <paramref name="blockId"/>, in design order.</summary>
    public static IReadOnlyList<RequestWayOut> WaysOut(JsonObject? root, string? blockId)
    {
        var result = new List<RequestWayOut>();
        if (root is null || string.IsNullOrWhiteSpace(blockId))
            return result;

        foreach (var rule in Array(root, "rules").OfType<JsonObject>())
        {
            if (!string.Equals(Str(rule, "fromBlockId"), blockId.Trim(), StringComparison.OrdinalIgnoreCase))
                continue;
            var toId = Str(rule, "toBlockId");
            var to = Block(root, toId);
            var settings = Settings(to);
            result.Add(new RequestWayOut(
                Str(rule, "proceedAction") ?? Str(rule, "action") ?? "Submit",
                toId,
                StepName(to),
                Str(to, "type"),
                Ids(settings, "users", "selectedUsers"),
                Ids(settings, "groups", "selectedGroups"),
                Bool(rule, "passwordAccess"),
                Bool(rule, "remarks"),
                Bool(rule, "signature"),
                Bool(rule, "confirm")));
        }
        return result;
    }

    /// <summary>The ways out an action takes (same matching as move-next: exact label, or the same Approve/Reject/... family).</summary>
    public static IReadOnlyList<RequestWayOut> WaysFor(IReadOnlyList<RequestWayOut> ways, string? action) =>
        string.IsNullOrWhiteSpace(action)
            ? ways
            : ways.Where(w => WorkflowStepActionsHelper.ReviewMatchesProceedAction(action, w.Action)).ToList();

    /// <summary>
    /// N-07: true when the web app asks for the person's password before <paramref name="action"/> at this step (the
    /// connection has Password on). With no action, true when any way out asks for it.
    /// </summary>
    public static bool AsksPassword(JsonObject? root, string? blockId, string? action) =>
        WaysFor(WaysOut(root, blockId), action).Any(w => w.AsksPassword);

    // ------------------------------------------------------------------------------------------------ field edit rules

    /// <summary>Stage "Editable fields" (<c>formEditAccess</c>): ALL (also FULL, unset), CUSTOM or NONE.</summary>
    public static string AccessMode(JsonObject? settings, string key)
    {
        var raw = Str(settings, key)?.Trim().ToUpperInvariant();
        return raw is "NONE" or "CUSTOM" ? raw : "ALL";
    }

    /// <summary>
    /// The access rule for this user, as the web's <c>findStageAccessRule</c>: their own rule, else a rule with no user,
    /// else the only rule of a single-user step. Never another user's rule.
    /// </summary>
    public static JsonObject? AccessRule(JsonObject? settings, string rulesKey, Guid userId)
    {
        var list = Array(settings, rulesKey).OfType<JsonObject>().ToList();
        var me = userId.ToString("D");
        var own = list.FirstOrDefault(r => string.Equals(IdOf(r["userId"]), me, StringComparison.OrdinalIgnoreCase));
        if (own is not null)
            return own;
        var shared = list.FirstOrDefault(r => string.IsNullOrWhiteSpace(IdOf(r["userId"])));
        if (shared is not null)
            return shared;
        return list.Count == 1 && Ids(settings, "users", "selectedUsers").Count <= 1 ? list[0] : null;
    }

    /// <summary>Field ids the stage explicitly lets this user edit (CUSTOM); these override a form read-only setting.</summary>
    public static HashSet<string>? StageEditableFieldIds(JsonObject? settings, Guid userId)
    {
        if (AccessMode(settings, "formEditAccess") != "CUSTOM")
            return null;
        return FieldIds(AccessRule(settings, "formEditControls", userId));
    }

    /// <summary>True when the stage hides the field from this user (Security &amp; Form Access, visibility).</summary>
    public static bool StageHidesField(JsonObject? settings, string fieldId, Guid userId)
    {
        var mode = AccessMode(settings, "formVisibilityAccess");
        if (mode == "ALL")
            return false;
        if (mode == "NONE")
            return true;
        var rule = AccessRule(settings, "formSecureControls", userId);
        if (rule is null)
            return false; // No rule for this user under CUSTOM: fields stay visible (web rule).
        var selected = FieldIds(rule);
        var show = string.Equals(Str(rule, "visibilityMode"), "SHOW", StringComparison.OrdinalIgnoreCase);
        return show ? !selected.Contains(fieldId) : selected.Contains(fieldId);
    }

    /// <summary>
    /// Why this user may not change the field at this stage, or null when they may. Order as the web app: calculated fields
    /// are always locked; the stage hides; stage NONE locks all, CUSTOM allows only the user's rule (and opens up a field the
    /// form locks); ALL leaves the form's own read-only and hidden settings in force.
    /// </summary>
    public static string? FieldLockReason(JsonObject? stageSettings, JsonObject? formField, string fieldId, Guid userId)
    {
        if (formField is not null && IsCalculated(formField))
            return "is calculated";
        if (StageHidesField(stageSettings, fieldId, userId))
            return "is hidden at this step";

        switch (AccessMode(stageSettings, "formEditAccess"))
        {
            case "NONE":
                return "can't be changed at this step";
            case "CUSTOM":
                return StageEditableFieldIds(stageSettings, userId) is { } editable && editable.Contains(fieldId)
                    ? null
                    : "is not one of the fields you may change at this step";
        }

        if (formField is not null && FormMakesReadOnly(formField))
            return "is read-only on the form";
        if (formField is not null && FormHides(formField))
            return "is hidden on the form";
        return null;
    }

    /// <summary>The form's fields by id (each object in the form design with an <c>id</c> and <c>settings</c> or <c>type</c>).</summary>
    public static Dictionary<string, JsonObject> FormFields(string? formJson)
    {
        var result = new Dictionary<string, JsonObject>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(formJson))
            return result;
        JsonNode? root;
        try
        {
            root = JsonNode.Parse(formJson);
        }
        catch (JsonException)
        {
            return result;
        }

        void Walk(JsonNode? node, int depth)
        {
            if (node is null || depth > 32)
                return;
            if (node is JsonArray arr)
            {
                foreach (var item in arr)
                    Walk(item, depth + 1);
                return;
            }
            if (node is not JsonObject obj)
                return;
            var id = IdOf(obj["id"]);
            if (!string.IsNullOrWhiteSpace(id) && (obj["settings"] is JsonObject || obj["type"] is JsonValue) && !result.ContainsKey(id))
                result[id] = obj;
            foreach (var (_, child) in obj)
                Walk(child, depth + 1);
        }

        Walk(root, 0);
        return result;
    }

    /// <summary>Port of the web's <c>isFieldReadOnly</c> (without the calculated check, see <see cref="IsCalculated"/>).</summary>
    public static bool FormMakesReadOnly(JsonObject field)
    {
        var settings = field["settings"] as JsonObject;
        var general = settings?["general"] as JsonObject;
        var specific = settings?["specific"] as JsonObject;
        var readonlySettings = (settings?["validation"] as JsonObject)?["readonlySettings"] as JsonObject;
        var visibility = Str(general, "visibility")?.ToUpperInvariant();
        return Bool(general, "readOnly")
            || Bool(specific, "isReadOnly")
            || Bool(readonlySettings, "isReadOnly")
            || Bool(readonlySettings, "state")
            || visibility is "READ_ONLY" or "DISABLE"
            || Bool(field, "readOnly")
            || Bool(field, "disabled");
    }

    public static bool FormHides(JsonObject field)
    {
        var general = (field["settings"] as JsonObject)?["general"] as JsonObject;
        return Bool(general, "hidden")
            || string.Equals(Str(general, "visibility"), "HIDDEN", StringComparison.OrdinalIgnoreCase)
            || Bool(field, "hidden");
    }

    public static bool IsCalculated(JsonObject field) =>
        string.Equals(Str(field, "type"), "CALCULATED", StringComparison.OrdinalIgnoreCase);

    // ------------------------------------------------------------------------------------------------ JSON helpers

    private static IEnumerable<JsonNode?> Array(JsonObject? obj, string key) =>
        obj?[key] is JsonArray arr ? arr : Enumerable.Empty<JsonNode?>();

    public static string? Str(JsonObject? obj, string key)
    {
        if (obj is null || !obj.TryGetPropertyValue(key, out var node) || node is not JsonValue value)
            return null;
        var text = value.TryGetValue<string>(out var s) ? s : value.ToJsonString();
        return string.IsNullOrWhiteSpace(text) ? null : text.Trim();
    }

    private static bool Bool(JsonObject? obj, string key)
    {
        if (obj is null || !obj.TryGetPropertyValue(key, out var node) || node is not JsonValue value)
            return false;
        if (value.TryGetValue<bool>(out var b))
            return b;
        if (value.TryGetValue<string>(out var s))
            return string.Equals(s.Trim(), "true", StringComparison.OrdinalIgnoreCase) || s.Trim() == "1";
        return value.TryGetValue<int>(out var n) && n != 0;
    }

    private static string? IdOf(JsonNode? node) => node switch
    {
        JsonObject o => IdOf(o["id"]),
        JsonValue v => v.TryGetValue<string>(out var s) ? s?.Trim() : v.ToJsonString().Trim('"').Trim(),
        _ => null
    };

    private static List<string> Ids(JsonObject? obj, params string[] keys)
    {
        var ids = new List<string>();
        foreach (var key in keys)
        {
            foreach (var entry in Array(obj, key))
            {
                var id = IdOf(entry);
                if (!string.IsNullOrWhiteSpace(id) && !ids.Contains(id, StringComparer.OrdinalIgnoreCase))
                    ids.Add(id);
            }
        }
        return ids;
    }

    private static HashSet<string> FieldIds(JsonObject? rule)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in Array(rule, "formFields"))
        {
            var id = IdOf(entry);
            if (!string.IsNullOrWhiteSpace(id))
                set.Add(id);
        }
        return set;
    }
}
