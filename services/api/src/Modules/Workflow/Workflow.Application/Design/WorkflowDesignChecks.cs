using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>
/// The checks of a design, shared by the design routes and publish. Errors block publishing; warnings do not. Pure: no I/O.
/// </summary>
public static class WorkflowDesignChecks
{
    public static IReadOnlyList<DesignIssue> Run(JsonObject root, IReadOnlyList<AgentUseFormControl>? formControls)
    {
        var issues = new List<DesignIssue>();
        var document = new WorkflowDesignDocument((JsonObject)root.DeepClone(), formControls);
        var blocks = document.Blocks.ToList();
        var rules = document.Rules.ToList();

        try
        {
            WorkflowSlaSettingsValidator.Validate(JsonSerializer.Deserialize<WorkflowJsonDto>(root.ToJsonString(), WorkflowJsonSerializerOptions.Deserialize));
        }
        catch (JsonException ex)
        {
            issues.Add(new DesignIssue(null, "unreadable", "The workflow definition could not be read: " + ex.Message, "Open it in the workflow editor and save it."));
        }
        catch (InvalidOperationException ex)
        {
            issues.Add(new DesignIssue(null, "sla", ex.Message, "Change the SLA settings in the workflow editor."));
        }

        foreach (var group in blocks.GroupBy(b => (Id(b) ?? string.Empty).Trim(), StringComparer.OrdinalIgnoreCase).Where(g => g.Key.Length == 0 || g.Count() > 1))
            issues.Add(new DesignIssue(group.Key, "step_id", "Two steps share an id, or a step has none.", "Remove the extra step in the workflow editor."));

        foreach (var rule in rules.Where(r => document.FindBlock(RuleFrom(r)) == null || document.FindBlock(RuleTo(r)) == null))
            issues.Add(new DesignIssue(RuleFrom(rule), "bad_connection", $"Connection \"{RuleAction(rule)}\" joins a step that is not there.", "Remove the connection."));

        var starts = blocks.Where(b => WorkflowDesignDocument.PlainType(b) == WorkflowStepTypes.Start).ToList();
        if (starts.Count != 1)
            issues.Add(new DesignIssue(null, "start", starts.Count == 0 ? "The workflow has no start step." : "The workflow has more than one start step.", "Keep exactly one start step."));
        if (blocks.All(b => WorkflowDesignDocument.PlainType(b) != WorkflowStepTypes.End))
            issues.Add(new DesignIssue(null, "no_end", "The workflow has no end step.", "Add an end step and connect to it."));

        var reachable = starts.Count == 1 ? Walk(Id(starts[0])!, rules, forward: true) : null;
        var finishing = blocks.Where(b => WorkflowDesignDocument.PlainType(b) == WorkflowStepTypes.End && Id(b) != null)
            .SelectMany(b => Walk(Id(b)!, rules, forward: false)).ToHashSet(StringComparer.OrdinalIgnoreCase);

        var (initiateType, formId) = AgentUseBuilder.InitiateUsing(root);
        var repositoryId = Str(Get(Get(Get(root, "settings") as JsonObject, "general") as JsonObject, "initiateUsing") as JsonObject, "repositoryId");
        var startId = starts.Count == 1 ? Id(starts[0]) : null;
        if (initiateType == "FORM" && formId == null)
            issues.Add(new DesignIssue(startId, "form_required", "The workflow starts from a form, but no form is chosen.", "Choose the form in the workflow settings."));
        if (initiateType == "DOCUMENT" && (string.IsNullOrWhiteSpace(repositoryId) || repositoryId == "0"))
            issues.Add(new DesignIssue(startId, "repository_required", "The workflow starts from a document, but no folder is chosen.", "Choose the folder in the workflow settings."));
        if (initiateType == "EMAIL")
            issues.Add(new DesignIssue(startId, "mailbox", "An e-mail workflow needs a connected mailbox, which these checks cannot see.", "Check the mailbox in the workflow editor.", "warning"));

        foreach (var block in blocks)
        {
            var id = Id(block) ?? string.Empty;
            var name = StepName(block);
            var type = WorkflowDesignDocument.PlainType(block);
            var outgoing = rules.Where(r => SameId(RuleFrom(r), id)).ToList();

            if (type != WorkflowStepTypes.End && outgoing.Count == 0)
                issues.Add(new DesignIssue(id, "no_way_out", $"\"{name}\" has no way out.", "Connect it to the next step."));
            else if (type != WorkflowStepTypes.End && !finishing.Contains(id))
                issues.Add(new DesignIssue(id, "no_path_to_end", $"From \"{name}\" the request can never reach an end.", "Connect one of its ways to a step that leads to the end."));
            if (reachable != null && !reachable.Contains(id))
                issues.Add(new DesignIssue(id, "unreachable", $"\"{name}\" cannot be reached from the start.", "Connect an earlier step to it, or remove it."));
            foreach (var twice in outgoing.GroupBy(r => RuleAction(r).Trim(), StringComparer.OrdinalIgnoreCase).Where(g => g.Count() > 1))
                issues.Add(new DesignIssue(id, "duplicate_way_out", $"\"{name}\" has two ways out named {twice.Key}.", "Rename or remove one.", "warning"));

            var settings = Settings(block);
            switch (type)
            {
                case WorkflowStepTypes.Approval:
                    CheckAssignees(issues, id, name, settings, formId, formControls);
                    break;
                case WorkflowStepTypes.Condition:
                    CheckCondition(issues, root, id, name, outgoing, formId, formControls);
                    break;
                case WorkflowStepTypes.Agent:
                    CheckAgent(issues, id, name, block, outgoing, formControls);
                    break;
            }
        }

        return issues;
    }

    private static bool Has(JsonObject? settings, string name) => Get(settings, name) is JsonArray { Count: > 0 };

    private static bool On(JsonObject? settings, string name) =>
        Get(settings, name) is JsonValue v && v.TryGetValue<bool>(out var on) && on;

    private static void CheckAssignees(List<DesignIssue> issues, string id, string name, JsonObject? settings, string? formId, IReadOnlyList<AgentUseFormControl>? controls)
    {
        var dynamicField = On(settings, "isDynamicUserEnabled");
        if (dynamicField)
        {
            var field = Str(settings, "dynamicUserField");
            if (formId == null)
                issues.Add(new DesignIssue(id, "form_required", $"\"{name}\" takes its person from the form, but the workflow has no form.", "Choose the form first, or assign people."));
            else if (controls != null && (field == null || controls.All(c => !string.Equals(c.Id, field, StringComparison.OrdinalIgnoreCase))))
                issues.Add(new DesignIssue(id, "unknown_field", $"\"{name}\" takes its person from a field that is not on the form.", "Choose a field of the form."));
        }

        var otherChoice = new[] { "isManagerEnabled", "isToRequesterEnabled", "isMasterUserEnabled", "isActedActivityEnabled", "isCoordinatorEnabled" }.Any(o => On(settings, o));
        if (!On(settings, "allUsers") && !Has(settings, "users") && !Has(settings, "groups") && !dynamicField)
        {
            issues.Add(otherChoice
                ? new DesignIssue(id, "assignees", $"\"{name}\" names nobody directly.", "Check who acts on it in the workflow editor.", "warning")
                : new DesignIssue(id, "no_assignees", $"Nobody is assigned to \"{name}\".", "Assign a user, a group or a form field."));
        }
    }

    private static void CheckCondition(
        List<DesignIssue> issues, JsonObject root, string id, string name, List<JsonObject> outgoing, string? formId, IReadOnlyList<AgentUseFormControl>? controls)
    {
        foreach (var way in new[] { WorkflowStepTypes.Satisfied, WorkflowStepTypes.NotSatisfied })
        {
            if (outgoing.All(r => !string.Equals(RuleAction(r).Trim(), way, StringComparison.OrdinalIgnoreCase)))
                issues.Add(new DesignIssue(id, "condition_way_out", $"\"{name}\" has no {way} connection.", $"Connect its {way} way out."));
        }

        if (formId == null)
        {
            issues.Add(new DesignIssue(id, "form_required", $"\"{name}\" reads form values, but the workflow has no form.", "Choose the form before the step settings."));
            return;
        }

        if (!WorkflowConditionJson.TryRead(root.ToJsonString(), id, out var config) || config == null)
        {
            issues.Add(new DesignIssue(id, "condition_incomplete", $"\"{name}\" has no condition set.", "Add at least one rule."));
            return;
        }

        if (!config.Standard)
        {
            if (config.MasterFormId == null || config.MasterMappings.Count == 0)
                issues.Add(new DesignIssue(id, "condition_incomplete", $"\"{name}\" looks values up in a master form that is not fully set.", "Complete it in the workflow editor."));
            return;
        }

        if (config.Rules.Count == 0)
            issues.Add(new DesignIssue(id, "condition_incomplete", $"\"{name}\" has no rules.", "Add at least one rule."));
        if (controls == null)
            return;
        var fields = config.Rules.SelectMany(r => new[] { r.FieldId, r.ValueIsField ? r.Value : null }).Where(f => !string.IsNullOrWhiteSpace(f));
        foreach (var field in fields.Where(f => controls.All(c => !FieldMatches(c, f!))).Distinct(StringComparer.OrdinalIgnoreCase))
            issues.Add(new DesignIssue(id, "unknown_field", $"\"{name}\" reads \"{field}\", which is not on the form.", "Use a field of the form."));
    }

    // Table columns are stored by their own id, and older definitions by a column id the control list holds.
    private static bool FieldMatches(AgentUseFormControl control, string field) =>
        string.Equals(control.Id, field.Trim(), StringComparison.OrdinalIgnoreCase)
        || (control.ColumnIds?.Contains(field.Trim(), StringComparer.OrdinalIgnoreCase) ?? false);

    private static void CheckAgent(List<DesignIssue> issues, string id, string name, JsonObject block, List<JsonObject> outgoing, IReadOnlyList<AgentUseFormControl>? controls)
    {
        var ruleIds = outgoing.Select(Id).Where(i => i != null).Select(i => i!.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var raw = AgentNode(block);
        // An agent without a decision field has no outcomes to route: pass an empty known list for it.
        var noOutcomes = raw != null && Get(raw, "outcomes") is JsonObject { Count: 0 };
        var found = AgentUseValidator.ValidateAgentNode(
            id, name, raw, ruleIds, _ => controls, noOutcomes ? _ => Array.Empty<string>() : null);
        foreach (var issue in found)
            issues.Add(new DesignIssue(id, "agent_step", issue.Message, "Open the agent step in the workflow editor and complete it."));
    }

    private static HashSet<string> Walk(string from, IReadOnlyList<JsonObject> rules, bool forward)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { from };
        var queue = new Queue<string>(seen);
        while (queue.Count > 0)
        {
            var current = queue.Dequeue();
            foreach (var rule in rules)
            {
                var (here, there) = forward ? (RuleFrom(rule), RuleTo(rule)) : (RuleTo(rule), RuleFrom(rule));
                if (SameId(here, current) && there != null && seen.Add(there))
                    queue.Enqueue(there);
            }
        }

        return seen;
    }
}
