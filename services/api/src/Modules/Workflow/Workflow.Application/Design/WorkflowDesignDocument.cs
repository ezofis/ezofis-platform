using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>Assignees already checked against the organization and the form.</summary>
public sealed record DesignStepPeople(IReadOnlyList<string> UserIds, IReadOnlyList<string> GroupIds, string? FormFieldId)
{
    public bool IsEmpty => UserIds.Count == 0 && GroupIds.Count == 0 && FormFieldId == null;
}

/// <summary>
/// The operations on a stored designer JSON (<c>blocks</c>, <c>rules</c>, <c>settings</c>). Pure: no I/O. The document is changed in place; keys
/// the operations do not know are kept. A refused operation throws <see cref="DesignRefusedException"/> and the caller stores nothing.
/// </summary>
public sealed partial class WorkflowDesignDocument
{
    private const int NameMax = 100;

    [GeneratedRegex("[^a-z0-9]+")]
    private static partial Regex NonAlnum();

    private readonly IReadOnlyList<AgentUseFormControl>? _controls;

    public WorkflowDesignDocument(JsonObject root, IReadOnlyList<AgentUseFormControl>? formControls = null)
    {
        Root = root;
        _controls = formControls;
        if (AgentUseJson.Blocks(root) == null)
            Set(root, "blocks", new JsonArray());
        if (AgentUseJson.Rules(root) == null)
            Set(root, "rules", new JsonArray());
    }

    public JsonObject Root { get; }
    private JsonArray BlockArray => AgentUseJson.Blocks(Root)!;
    private JsonArray RuleArray => AgentUseJson.Rules(Root)!;
    public IEnumerable<JsonObject> Blocks => Objects(BlockArray);
    public IEnumerable<JsonObject> Rules => Objects(RuleArray);

    public JsonObject? FindBlock(string? id) => Blocks.FirstOrDefault(b => SameId(Id(b), id));

    public JsonObject Block(string? id, string path = "step_id") =>
        FindBlock(id) ?? throw new DesignRefusedException($"The workflow has no step with the id \"{id}\".", path, 404, "step_not_found");

    public List<JsonObject> Outgoing(string stepId) => Rules.Where(r => SameId(RuleFrom(r), stepId)).ToList();

    public static string PlainType(JsonObject block) => WorkflowStepTypes.Of(Type(block));

    private static string Slug(string text, string fallback)
    {
        var part = NonAlnum().Replace(text.ToLowerInvariant(), "_").Trim('_');
        if (part.Length > 40)
            part = part[..40].TrimEnd('_');
        return part.Length == 0 ? fallback : part;
    }

    private static string Unique(string wanted, IEnumerable<string?> taken)
    {
        var used = new HashSet<string>(taken.Where(t => t != null)!, StringComparer.OrdinalIgnoreCase);
        var id = wanted;
        for (var n = 2; used.Contains(id); n++)
            id = $"{wanted}_{n}";
        return id;
    }

    private static string CheckName(string? name)
    {
        var value = name?.Trim();
        if (string.IsNullOrEmpty(value) || value.Length > NameMax)
            throw new DesignRefusedException($"Give the step a name of 1 to {NameMax} characters.", "name");
        return value;
    }

    private static string CheckWayOut(string? wayOut)
    {
        var value = wayOut?.Trim();
        if (string.IsNullOrEmpty(value) || value.Length > 60)
            throw new DesignRefusedException("Name the way out (1 to 60 characters), for example Approve or Reject.", "way_out");
        return value;
    }

    private static string NormalWayOut(string type, string wayOut)
    {
        if (type != WorkflowStepTypes.Condition)
            return wayOut;
        var text = wayOut.Replace('_', ' ').Trim().ToUpperInvariant();
        return text is WorkflowStepTypes.Satisfied or WorkflowStepTypes.NotSatisfied
            ? text
            : throw new DesignRefusedException($"A condition has the ways out {WorkflowStepTypes.Satisfied} and {WorkflowStepTypes.NotSatisfied}.", "way_out");
    }

    private static bool SameLabel(JsonObject rule, string wayOut) =>
        string.Equals(RuleAction(rule).Trim(), wayOut.Trim(), StringComparison.OrdinalIgnoreCase);

    /// <summary>The way out an operation means: the named one, else the only or main one. Rule null = that way out is not connected yet.</summary>
    private (string WayOut, JsonObject? Rule) PickWayOut(JsonObject block, string? wayOut)
    {
        var type = PlainType(block);
        var outgoing = Outgoing(Id(block)!);
        if (!string.IsNullOrWhiteSpace(wayOut))
        {
            var label = NormalWayOut(type, CheckWayOut(wayOut));
            return (label, outgoing.FirstOrDefault(r => SameLabel(r, label)));
        }

        if (outgoing.Count == 1)
            return (RuleAction(outgoing[0]), outgoing[0]);
        foreach (var main in WorkflowStepTypes.MainWaysOut(type))
        {
            var rule = outgoing.FirstOrDefault(r => SameLabel(r, main));
            if (rule != null || outgoing.Count == 0)
                return (main, rule);
        }

        throw new DesignRefusedException(
            $"\"{StepName(block)}\" has several ways out ({string.Join(", ", outgoing.Select(RuleAction))}). Say which one with way_out.", "way_out");
    }

    private JsonObject AddRule(string from, string wayOut, string to)
    {
        var id = Unique($"r_{from}_{Slug(wayOut, "next")}", Rules.Select(Id));
        var rule = new JsonObject
        {
            ["action"] = wayOut,
            ["confirm"] = false,
            ["fromBlockId"] = from,
            ["id"] = id,
            ["left"] = 0,
            ["passwordAccess"] = false,
            ["proceedAction"] = wayOut,
            ["remarks"] = false,
            ["signature"] = false,
            ["toBlockId"] = to,
            ["top"] = 0,
        };
        RuleArray.Add(rule);
        return rule;
    }

    private static void Retarget(JsonObject rule, string to) => Set(rule, "toBlockId", to);

    private static JsonObject EnsureSettings(JsonObject block)
    {
        if (AgentUseJson.Settings(block) is { } settings)
            return settings;
        var created = new JsonObject();
        Set(block, "settings", created);
        return created;
    }

    private JsonObject NewBlock(string id, string type, string name)
    {
        var (blockType, toolType, color, icon) = type switch
        {
            WorkflowStepTypes.Start => ("START", "form_submission", "#2BCCBA", "mdi-form-select"),
            WorkflowStepTypes.Approval => ("INTERNAL_ACTOR", "manual_user", "#A65EEA", "mdi-account-check-outline"),
            WorkflowStepTypes.Condition => ("CONDITION", "condition", "#f97316", "mdi-call-split"),
            WorkflowStepTypes.End => ("END", "end", "#A65EEA", "mdi-flag-checkered"),
            _ => throw new DesignRefusedException("Unknown step type.", "type"),
        };
        var block = new JsonObject
        {
            ["color"] = color,
            ["height"] = 90,
            ["icon"] = icon,
            ["id"] = id,
            ["left"] = 0,
            ["top"] = 0,
            ["type"] = blockType,
            ["width"] = 175,
            ["settings"] = new JsonObject { ["label"] = name, ["toolType"] = toolType, ["users"] = new JsonArray(), ["groups"] = new JsonArray() },
        };
        if (type == WorkflowStepTypes.Condition)
        {
            var settings = (JsonObject)block["settings"]!;
            settings["standardCondition"] = true;
            settings["logicCombine"] = "ALL";
            settings["conditions"] = new JsonObject { ["groupLogic"] = "ALL", ["condition"] = new JsonArray() };
        }

        return block;
    }

    /// <summary>A new draft's graph: Start -&gt; End.</summary>
    public void CreateStartAndEnd()
    {
        BlockArray.Add(NewBlock("start", WorkflowStepTypes.Start, "Start"));
        BlockArray.Add(NewBlock("end", WorkflowStepTypes.End, "End"));
        AddRule("start", "Submit", "end");
    }

    // ------------------------------------------------------------------------------------------------ steps

    public JsonObject AddStep(string? type, string? name, string? afterStepId, string? wayOut, JsonElement? settings)
    {
        var plain = type?.Trim().ToLowerInvariant();
        if (plain == WorkflowStepTypes.Agent)
            throw new DesignRefusedException("Add an agent step with agent_use_attach (POST /api/agent-builder/agents/{slug}/use/attach).", "type");
        if (plain is not (WorkflowStepTypes.Approval or WorkflowStepTypes.Condition or WorkflowStepTypes.End))
            throw new DesignRefusedException("The step types you can add are approval, condition and end.", "type");
        var label = CheckName(name);
        var after = Block(afterStepId, "after_step_id");
        if (PlainType(after) == WorkflowStepTypes.End)
            throw new DesignRefusedException($"\"{StepName(after)}\" ends the workflow, so nothing comes after it.", "after_step_id");

        var (out_, rule) = PickWayOut(after, wayOut);
        if (plain == WorkflowStepTypes.End && rule != null)
            throw new DesignRefusedException($"The way out {out_} is already connected. An end step goes on a way out that is not connected yet.", "way_out");

        var id = Unique(Slug(label, "step"), Blocks.Select(Id));
        var block = NewBlock(id, plain, label);
        BlockArray.Add(block);
        if (rule == null)
        {
            AddRule(Id(after)!, out_, id);
        }
        else
        {
            var oldTarget = RuleTo(rule)!;
            Retarget(rule, id);
            if (plain == WorkflowStepTypes.Condition)
            {
                AddRule(id, WorkflowStepTypes.Satisfied, oldTarget);
                AddRule(id, WorkflowStepTypes.NotSatisfied, oldTarget);
            }
            else
            {
                AddRule(id, WorkflowStepTypes.MainWaysOut(plain)[0], oldTarget);
            }
        }

        if (settings is { ValueKind: not JsonValueKind.Null and not JsonValueKind.Undefined } given)
            ApplySettings(block, given);
        return block;
    }

    public JsonObject UpdateStep(string? stepId, string? name, JsonElement? settings)
    {
        var block = Block(stepId);
        var hasSettings = settings is { ValueKind: not JsonValueKind.Null and not JsonValueKind.Undefined };
        if (name == null && !hasSettings)
            throw new DesignRefusedException("Send a name or settings to change.", "name");
        if (name != null)
            Set(EnsureSettings(block), "label", CheckName(name));
        if (hasSettings)
            ApplySettings(block, settings!.Value);
        return block;
    }

    private void ApplySettings(JsonObject block, JsonElement given)
    {
        if (given.ValueKind != JsonValueKind.Object)
            throw new DesignRefusedException("settings is an object.", "settings");
        var type = PlainType(block);
        var settings = EnsureSettings(block);
        foreach (var property in given.EnumerateObject())
        {
            switch (type, property.Name)
            {
                case (WorkflowStepTypes.Approval, "convert_attachments_to_pdf"):
                    Set(settings, "convertAttachmentsToPdf", Flag(property));
                    break;
                case (WorkflowStepTypes.Approval, "document_sign"):
                    Set(settings, "documentSign", Flag(property));
                    break;
                case (WorkflowStepTypes.Condition, "match"):
                    var match = property.Value.ValueKind == JsonValueKind.String ? property.Value.GetString()!.ToUpperInvariant() : null;
                    if (match is not ("ALL" or "ANY"))
                        throw new DesignRefusedException("match is all or any.", "settings.match");
                    Set(Conditions(settings), "groupLogic", match);
                    Set(settings, "logicCombine", match);
                    break;
                case (WorkflowStepTypes.Condition, "rules"):
                    Set(Conditions(settings), "condition", ConditionRules(property.Value));
                    Set(settings, "standardCondition", true);
                    break;
                default:
                    throw new DesignRefusedException(
                        $"A {type} step has no setting \"{property.Name}\" here. See GET /api/workflows/design/step-types.", $"settings.{property.Name}");
            }
        }
    }

    private static bool Flag(JsonProperty property) => property.Value.ValueKind switch
    {
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        _ => throw new DesignRefusedException($"{property.Name} is true or false.", $"settings.{property.Name}"),
    };

    private static JsonObject Conditions(JsonObject settings)
    {
        var node = Get(settings, "conditions");
        // Older saves keep the conditions as a JSON string.
        if (node is JsonValue value && value.TryGetValue<string>(out var text))
        {
            try
            {
                node = JsonNode.Parse(text);
            }
            catch (JsonException)
            {
                node = null;
            }

            if (node is JsonObject parsed)
                Set(settings, "conditions", parsed);
        }

        if (node is JsonObject conditions)
            return conditions;
        var created = new JsonObject { ["groupLogic"] = "ALL", ["condition"] = new JsonArray() };
        Set(settings, "conditions", created);
        return created;
    }

    private JsonArray ConditionRules(JsonElement rules)
    {
        if (rules.ValueKind != JsonValueKind.Array)
            throw new DesignRefusedException("rules is a list of {field, op, value}.", "settings.rules");
        var result = new JsonArray();
        var i = 0;
        foreach (var rule in rules.EnumerateArray())
        {
            var path = $"settings.rules[{i++}]";
            if (rule.ValueKind != JsonValueKind.Object)
                throw new DesignRefusedException("Each rule is {field, op, value}.", path);
            var field = Text(rule, "field") ?? throw new DesignRefusedException("The rule needs a field.", path + ".field");
            var op = Text(rule, "op")?.ToUpperInvariant();
            if (op == null || !WorkflowStepTypes.Operators.Contains(op))
                throw new DesignRefusedException($"op is one of {string.Join(", ", WorkflowStepTypes.Operators)}.", path + ".op");
            var isField = rule.TryGetProperty("value_is_field", out var f) && f.ValueKind == JsonValueKind.True;
            var value = Text(rule, "value") ?? string.Empty;
            if (value.Length == 0 && op is not ("IS_EMPTY" or "IS_NOT_EMPTY"))
                throw new DesignRefusedException("The rule needs a value.", path + ".value");
            result.Add(new JsonObject
            {
                ["name"] = FormField(field, path + ".field"),
                ["logic"] = op,
                ["value"] = isField ? FormField(value, path + ".value") : value,
                ["fieldValue"] = isField,
            });
        }

        return result;
    }

    private static string? Text(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var v)
            ? v.ValueKind switch
            {
                JsonValueKind.String => string.IsNullOrWhiteSpace(v.GetString()) ? null : v.GetString()!.Trim(),
                JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False or JsonValueKind.Array or JsonValueKind.Object => v.GetRawText(),
                _ => null,
            }
            : null;

    /// <summary>The id of a form field given by id or label. The workflow's form comes first: settings that read it need one.</summary>
    public string FormField(string idOrLabel, string path)
    {
        if (AgentUseBuilder.InitiateUsing(Root).FormId == null)
            throw new DesignRefusedException("The workflow has no form. Choose the form before settings that read its fields.", path);
        if (_controls == null)
            throw new DesignRefusedException("The workflow's form could not be read.", path);
        var match = _controls.FirstOrDefault(c => string.Equals(c.Id, idOrLabel, StringComparison.OrdinalIgnoreCase));
        if (match == null)
        {
            var byLabel = _controls.Where(c => string.Equals(c.Label, idOrLabel, StringComparison.OrdinalIgnoreCase)).ToList();
            match = byLabel.Count == 1 ? byLabel[0] : null;
        }

        return match?.Id ?? throw new DesignRefusedException(
            $"The workflow's form has no field \"{idOrLabel}\". Fields: {string.Join(", ", _controls.Take(40).Select(c => c.Label))}.", path);
    }

    public void SetPeople(JsonObject block, DesignStepPeople people)
    {
        var type = PlainType(block);
        if (type is not (WorkflowStepTypes.Approval or WorkflowStepTypes.Start))
            throw new DesignRefusedException($"\"{StepName(block)}\" is not a person step, so nobody is assigned to it.", "step_id");
        if (type == WorkflowStepTypes.Start && people.FormFieldId != null)
            throw new DesignRefusedException("The start step takes users and groups, not a form field.", "assignees");
        var settings = EnsureSettings(block);
        Set(settings, "users", new JsonArray(people.UserIds.Select(u => (JsonNode)u).ToArray()));
        Set(settings, "groups", new JsonArray(people.GroupIds.Select(g => (JsonNode)g).ToArray()));
        Set(settings, "isUserEnabled", people.UserIds.Count > 0);
        Set(settings, "allUsers", false);
        Set(settings, "isGroupEnabled", people.GroupIds.Count > 0);
        Set(settings, "isDynamicUserEnabled", people.FormFieldId != null);
        Set(settings, "dynamicUserField", people.FormFieldId);
        // Other "who acts" options of the editor are replaced by this list.
        foreach (var other in new[] { "isManagerEnabled", "isToRequesterEnabled", "isMasterUserEnabled", "isActedActivityEnabled", "isCoordinatorEnabled" })
        {
            if (Get(settings, other) != null)
                Set(settings, other, false);
        }

        settings.Remove("selectedUsers");
        settings.Remove("selectedGroups");
    }

    /// <summary>Takes the step out: what led to it goes on to where its main way out went.</summary>
    public void RemoveStep(string? stepId, bool reconnect)
    {
        var block = Block(stepId);
        var id = Id(block)!;
        var type = PlainType(block);
        if (type == WorkflowStepTypes.Start)
            throw new DesignRefusedException("The start step cannot be removed.", "step_id");
        if (type == WorkflowStepTypes.End && Blocks.Count(b => PlainType(b) == WorkflowStepTypes.End) == 1)
            throw new DesignRefusedException("The workflow needs an end step.", "step_id");

        var target = reconnect && Outgoing(id).Count > 0 ? RuleTo(PickMainRule(block)) : null;
        if (target != null && SameId(target, id))
            target = null;
        foreach (var rule in Rules.ToList())
        {
            if (SameId(RuleFrom(rule), id))
                RuleArray.Remove(rule);
            else if (SameId(RuleTo(rule), id))
            {
                if (target != null && !SameId(RuleFrom(rule), target))
                    Retarget(rule, target);
                else
                    RuleArray.Remove(rule);
            }
        }

        BlockArray.Remove(block);
    }

    private JsonObject PickMainRule(JsonObject block)
    {
        var outgoing = Outgoing(Id(block)!);
        foreach (var main in WorkflowStepTypes.MainWaysOut(PlainType(block)))
        {
            var rule = outgoing.FirstOrDefault(r => SameLabel(r, main));
            if (rule != null)
                return rule;
        }

        return outgoing[0];
    }

    /// <summary>Takes the step out of its place and puts it on a way out of another step. Connection ids are kept where possible.</summary>
    public void MoveStep(string? stepId, string? afterStepId, string? wayOut)
    {
        var block = Block(stepId);
        var id = Id(block)!;
        var type = PlainType(block);
        if (type is WorkflowStepTypes.Start or WorkflowStepTypes.End)
            throw new DesignRefusedException("The start and end steps cannot be moved. Use connect to change what leads to an end.", "step_id");
        var after = Block(afterStepId, "after_step_id");
        if (SameId(Id(after), id) || PlainType(after) == WorkflowStepTypes.End)
            throw new DesignRefusedException("Choose another step to put it after.", "after_step_id");
        if (Outgoing(id).Count == 0)
            throw new DesignRefusedException($"\"{StepName(block)}\" has no way out yet. Connect it first.", "step_id");

        var main = PickMainRule(block);
        var oldTarget = RuleTo(main)!;
        foreach (var rule in Rules.Where(r => SameId(RuleTo(r), id)).ToList())
        {
            if (SameId(RuleFrom(rule), oldTarget) || SameId(oldTarget, id))
                RuleArray.Remove(rule);
            else
                Retarget(rule, oldTarget);
        }

        var (out_, onRule) = PickWayOut(after, wayOut);
        if (onRule == null)
        {
            AddRule(Id(after)!, out_, id);
            return;
        }

        var newTarget = RuleTo(onRule)!;
        Retarget(onRule, id);
        foreach (var rule in Outgoing(id).Where(r => SameId(RuleTo(r), oldTarget)))
            Retarget(rule, newTarget);
    }

    // ------------------------------------------------------------------------------------------------ connections

    public JsonObject Connect(string? fromStepId, string? wayOut, string? toStepId)
    {
        var from = Block(fromStepId, "from_step_id");
        var to = Block(toStepId, "to_step_id");
        if (PlainType(from) == WorkflowStepTypes.End)
            throw new DesignRefusedException("Nothing leaves an end step.", "from_step_id");
        if (PlainType(to) == WorkflowStepTypes.Start)
            throw new DesignRefusedException("Nothing leads back to the start step.", "to_step_id");
        if (SameId(Id(from), Id(to)))
            throw new DesignRefusedException("A step cannot lead to itself.", "to_step_id");
        var label = NormalWayOut(PlainType(from), CheckWayOut(wayOut));
        var existing = Outgoing(Id(from)!).FirstOrDefault(r => SameLabel(r, label));
        if (existing == null)
            return AddRule(Id(from)!, label, Id(to)!);
        Retarget(existing, Id(to)!);
        return existing;
    }

    public void Disconnect(string? connectionId)
    {
        var rule = Rules.FirstOrDefault(r => SameId(Id(r), connectionId))
                   ?? throw new DesignRefusedException($"The workflow has no connection with the id \"{connectionId}\".", "connection_id", 404, "connection_not_found");
        RuleArray.Remove(rule);
    }
}
