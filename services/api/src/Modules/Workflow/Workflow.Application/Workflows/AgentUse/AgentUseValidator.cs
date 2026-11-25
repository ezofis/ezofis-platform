using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows.Commands.CreateWorkflow;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Workflows.AgentUse;

/// <summary>
/// The checks a workflow made or changed by the Use-it routes must pass before it is saved (contracts/agent-builder/use-api.md, "Checks"):
/// it reads as the editor's designer JSON and passes the save's SLA check, its steps and rules form a sound graph, and every Agent step passes the
/// Agent-step checks of the editor (<c>validateAgentNode</c> in apps/web <c>pages/workflows/utils/agentNode.ts</c>, errors only). Messages are plain
/// language and name the step. Pure: no I/O.
/// </summary>
public static partial class AgentUseValidator
{
    [GeneratedRegex(@"^(ticket|form)\.[A-Za-z0-9_.\-]+$")]
    private static partial Regex InputSource();

    /// <param name="formControls">Controls of a form by form id, when known (null result = not known, the control checks are skipped).</param>
    /// <param name="outcomesOf">Routing outcomes of an agent by slug, when known (null = not known).</param>
    public static IReadOnlyList<AgentUseIssue> Validate(
        JsonNode? root,
        Func<string, IReadOnlyList<AgentUseFormControl>?>? formControls = null,
        Func<string, IReadOnlyList<string>?>? outcomesOf = null)
    {
        var issues = new List<AgentUseIssue>();
        if (root is not JsonObject)
        {
            issues.Add(new AgentUseIssue("definition", "The workflow definition is not a JSON object."));
            return issues;
        }

        // 1. The save path reads it as WorkflowJsonDto and runs the SLA check; the same here, so a definition that passes saves.
        try
        {
            var dto = JsonSerializer.Deserialize<WorkflowJsonDto>(root.ToJsonString(), WorkflowJsonSerializerOptions.Deserialize);
            WorkflowSlaSettingsValidator.Validate(dto);
        }
        catch (JsonException ex)
        {
            issues.Add(new AgentUseIssue("definition", "The workflow definition could not be read: " + ex.Message));
            return issues;
        }
        catch (InvalidOperationException ex)
        {
            issues.Add(new AgentUseIssue("settings.sla", ex.Message));
        }

        var blocks = Objects(Blocks(root)).ToList();
        var rules = Objects(Rules(root)).ToList();
        if (blocks.Count == 0)
        {
            issues.Add(new AgentUseIssue("blocks", "The workflow has no steps."));
            return issues;
        }

        // 2. Graph: unique ids, rules join existing steps, one start, an end, a way out of every step, every step reachable.
        var byId = new Dictionary<string, JsonObject>(StringComparer.OrdinalIgnoreCase);
        foreach (var block in blocks)
        {
            var id = Id(block);
            if (string.IsNullOrWhiteSpace(id))
                issues.Add(new AgentUseIssue("blocks", $"Step \"{StepName(block)}\" has no id."));
            else if (!byId.TryAdd(id.Trim(), block))
                issues.Add(new AgentUseIssue($"steps.{id}", $"Two steps have the id {id}."));
        }

        var ruleIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var rule in rules)
        {
            var id = Id(rule);
            if (string.IsNullOrWhiteSpace(id))
                issues.Add(new AgentUseIssue("rules", "A connection between two steps has no id."));
            else if (!ruleIds.Add(id.Trim()))
                issues.Add(new AgentUseIssue($"rules.{id}", $"Two connections have the id {id}."));
            var from = RuleFrom(rule);
            var to = RuleTo(rule);
            if (from == null || !byId.ContainsKey(from.Trim()) || to == null || !byId.ContainsKey(to.Trim()))
                issues.Add(new AgentUseIssue($"rules.{id}", $"Connection \"{RuleAction(rule)}\" ({id}) joins a step that is not in the workflow."));
        }

        var starts = blocks.Where(b => Type(b) == "START").ToList();
        if (starts.Count != 1)
            issues.Add(new AgentUseIssue("blocks", starts.Count == 0 ? "The workflow has no start step." : "The workflow has more than one start step."));
        if (!blocks.Any(b => Type(b) == "END"))
            issues.Add(new AgentUseIssue("blocks", "The workflow has no end step."));

        foreach (var block in blocks.Where(b => Type(b) != "END"))
        {
            if (!rules.Any(r => SameId(RuleFrom(r), Id(block))))
                issues.Add(new AgentUseIssue($"steps.{Id(block)}", $"\"{StepName(block)}\" has no way out."));
        }

        if (starts.Count == 1)
        {
            var reachable = Reachable(Id(starts[0])!, rules);
            foreach (var block in blocks.Where(b => Id(b) != null && !reachable.Contains(Id(b)!.Trim())))
                issues.Add(new AgentUseIssue($"steps.{Id(block)}", $"\"{StepName(block)}\" cannot be reached from the start."));
        }

        // 3. Agent steps: the editor's checks.
        foreach (var block in blocks)
        {
            var raw = AgentNode(block);
            if (raw == null && Type(block) != "AGENT")
                continue;
            var id = Id(block) ?? string.Empty;
            var outgoing = rules.Where(r => SameId(RuleFrom(r), id)).Select(Id).Where(i => i != null).Select(i => i!.Trim())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            issues.AddRange(ValidateAgentNode(id, StepName(block), raw, outgoing, formControls, outcomesOf));
        }

        return issues;
    }

    /// <summary>Port of the web's <c>validateAgentNode</c> (errors only; warnings never block a save there either).</summary>
    public static IReadOnlyList<AgentUseIssue> ValidateAgentNode(
        string stepId,
        string stepName,
        JsonObject? raw,
        IReadOnlySet<string> ruleIds,
        Func<string, IReadOnlyList<AgentUseFormControl>?>? formControls = null,
        Func<string, IReadOnlyList<string>?>? outcomesOf = null)
    {
        var issues = new List<AgentUseIssue>();
        void Add(string path, string message) => issues.Add(new AgentUseIssue($"steps.{stepId}.{path}", $"{stepName}: {message}"));

        AgentNodeSettings? node = null;
        if (raw != null)
        {
            using var doc = JsonDocument.Parse(raw.ToJsonString());
            if (WorkflowAgentNodeJson.TryParse(doc.RootElement, out var parsed))
                node = parsed;
        }

        if (node == null || string.IsNullOrWhiteSpace(node.AgentSlug))
        {
            Add("agentSlug", "Pick the agent this step runs.");
            return issues;
        }

        if (string.Equals(node.VersionPolicy, AgentVersionPolicies.Pinned, StringComparison.OrdinalIgnoreCase) && node.PinnedVersion is null or < 1)
            Add("pinnedVersion", "Choose the pinned version.");

        var outcomes = node.Outcomes ?? new Dictionary<string, string>();
        var known = outcomesOf?.Invoke(node.AgentSlug);
        if (outcomes.Count == 0 && known == null)
            Add("outcomes", "Route at least one agent outcome.");
        foreach (var (outcome, ruleId) in outcomes)
        {
            if (string.IsNullOrWhiteSpace(ruleId) || !ruleIds.Contains(ruleId.Trim()))
                Add($"outcomes.{outcome}", $"Outcome {outcome} points to a route that no longer exists.");
        }

        var failed = node.OnFailed ?? new AgentNodeFailurePolicy();
        var policy = (failed.Policy ?? AgentFailurePolicies.RouteToReview).Trim().ToLowerInvariant();
        foreach (var outcome in known ?? Array.Empty<string>())
        {
            if (policy != AgentFailurePolicies.RouteToReview && !outcomes.Keys.Any(k => string.Equals(k, outcome, StringComparison.OrdinalIgnoreCase)))
                Add($"outcomes.{outcome}", $"Outcome {outcome} has no route.");
        }

        if (policy == AgentFailurePolicies.RouteToReview)
        {
            if (string.IsNullOrWhiteSpace(failed.RuleId))
                Add("onFailed.ruleId", "Choose the review route used when the agent fails.");
            else if (!ruleIds.Contains(failed.RuleId.Trim()))
                Add("onFailed.ruleId", "The failure route no longer exists.");
        }
        else if (policy == AgentFailurePolicies.Retry && !string.IsNullOrWhiteSpace(failed.RuleId) && !ruleIds.Contains(failed.RuleId.Trim()))
        {
            Add("onFailed.ruleId", "The route used after retries no longer exists.");
        }

        foreach (var (key, source) in node.Inputs?.Fields ?? new Dictionary<string, string>())
        {
            if (string.IsNullOrWhiteSpace(key) || source == null || !InputSource().IsMatch(source))
                Add($"inputs.fields.{key}", $"Input \"{(string.IsNullOrWhiteSpace(key) ? "(unnamed)" : key)}\" needs a name and a source.");
        }

        foreach (var (key, id) in node.Inputs?.Steps ?? new Dictionary<string, string>())
        {
            if (string.IsNullOrWhiteSpace(key) || string.IsNullOrWhiteSpace(id))
                Add($"inputs.steps.{key}", $"Earlier step \"{(string.IsNullOrWhiteSpace(key) ? "(unnamed)" : key)}\" needs a name and a step.");
        }

        if (node.Scoring is { AutoProceedAt: { } auto, ReviewBelow: { } review } && auto < review)
            Add("scoring", "Auto-proceed threshold must be at or above the review threshold.");

        if (node.Form != null)
        {
            var controls = string.IsNullOrWhiteSpace(node.Form.FormId) ? null : formControls?.Invoke(node.Form.FormId);
            for (var i = 0; i < node.Form.Mapping.Count; i++)
            {
                var entry = node.Form.Mapping[i];
                if (string.IsNullOrWhiteSpace(entry.Path) || string.IsNullOrWhiteSpace(entry.ControlJsonId))
                {
                    Add($"form.mapping[{i}]", "A mapping row is missing its output or its form control.");
                    continue;
                }

                if (controls == null)
                    continue;
                var control = controls.FirstOrDefault(c => string.Equals(c.Id, entry.ControlJsonId, StringComparison.OrdinalIgnoreCase));
                if (control == null)
                {
                    Add($"form.mapping[{i}]", $"{entry.Path} is mapped to a control that is not on the form.");
                }
                else if (string.Equals(entry.Kind, "table", StringComparison.OrdinalIgnoreCase))
                {
                    var columns = entry.Columns ?? new List<AgentMappingColumn>();
                    for (var j = 0; j < columns.Count; j++)
                    {
                        if (!(control.ColumnIds ?? Array.Empty<string>()).Contains(columns[j].ColumnJsonId, StringComparer.OrdinalIgnoreCase))
                            Add($"form.mapping[{i}].columns[{j}]", $"Column {columns[j].Path} is mapped to a column that is not in the table.");
                    }
                }
            }
        }

        return issues;
    }

    /// <summary>
    /// Attach: the changed workflow must pass <see cref="Validate"/> except for problems the workflow already had, and nothing that was there may
    /// change: every step and its settings, every rule (the one the step is put on keeps id, start and label and ends at the new step), the
    /// workflow settings, and every step reachable before stays reachable.
    /// </summary>
    public static IReadOnlyList<AgentUseIssue> ValidateAttach(
        JsonNode before,
        JsonNode after,
        string newStepId,
        string insertedOnRuleId,
        string newRuleId,
        Func<string, IReadOnlyList<AgentUseFormControl>?>? formControls = null,
        Func<string, IReadOnlyList<string>?>? outcomesOf = null)
    {
        var old = Validate(before, formControls, outcomesOf).Select(Key).ToHashSet(StringComparer.Ordinal);
        var issues = Validate(after, formControls, outcomesOf).Where(i => !old.Contains(Key(i))).ToList();

        var beforeObj = before as JsonObject;
        var afterObj = after as JsonObject;
        foreach (var (key, value) in beforeObj ?? new JsonObject())
        {
            if (string.Equals(key, "blocks", StringComparison.OrdinalIgnoreCase) || string.Equals(key, "rules", StringComparison.OrdinalIgnoreCase))
                continue;
            if (afterObj == null || !afterObj.TryGetPropertyValue(key, out var now) || !JsonNode.DeepEquals(value, now))
                issues.Add(new AgentUseIssue(key, $"The workflow's {key} would change."));
        }

        var beforeBlocks = Objects(Blocks(before)).ToList();
        var afterBlocks = Objects(Blocks(after)).ToList();
        foreach (var block in beforeBlocks)
        {
            var match = afterBlocks.FirstOrDefault(b => SameId(Id(b), Id(block)));
            if (match == null)
                issues.Add(new AgentUseIssue($"steps.{Id(block)}", $"\"{StepName(block)}\" would be removed."));
            else if (!JsonNode.DeepEquals(block, match))
                issues.Add(new AgentUseIssue($"steps.{Id(block)}", $"\"{StepName(block)}\" would change."));
        }

        var added = afterBlocks.Where(b => !beforeBlocks.Any(o => SameId(Id(o), Id(b)))).ToList();
        if (added.Count != 1 || !SameId(Id(added[0]), newStepId))
            issues.Add(new AgentUseIssue("blocks", "Only the agent step may be added."));

        var beforeRules = Objects(Rules(before)).ToList();
        var afterRules = Objects(Rules(after)).ToList();
        foreach (var rule in beforeRules)
        {
            var match = afterRules.FirstOrDefault(r => SameId(Id(r), Id(rule)));
            if (match == null)
            {
                issues.Add(new AgentUseIssue($"rules.{Id(rule)}", $"Connection \"{RuleAction(rule)}\" would be removed."));
            }
            else if (SameId(Id(rule), insertedOnRuleId))
            {
                if (!SameId(RuleFrom(rule), RuleFrom(match)) || RuleAction(rule) != RuleAction(match) || !SameId(RuleTo(match), newStepId))
                    issues.Add(new AgentUseIssue($"rules.{Id(rule)}", $"Connection \"{RuleAction(rule)}\" would change more than its end."));
            }
            else if (!JsonNode.DeepEquals(rule, match))
            {
                issues.Add(new AgentUseIssue($"rules.{Id(rule)}", $"Connection \"{RuleAction(rule)}\" would change."));
            }
        }

        var addedRules = afterRules.Where(r => !beforeRules.Any(o => SameId(Id(o), Id(r)))).ToList();
        if (addedRules.Count != 1 || !SameId(Id(addedRules[0]), newRuleId))
            issues.Add(new AgentUseIssue("rules", "Only the agent step's own connection may be added."));

        var startBefore = beforeBlocks.FirstOrDefault(b => Type(b) == "START");
        var startAfter = afterBlocks.FirstOrDefault(b => Type(b) == "START");
        if (startBefore != null && startAfter != null)
        {
            var was = Reachable(Id(startBefore)!, beforeRules);
            var now = Reachable(Id(startAfter)!, afterRules);
            foreach (var id in was.Where(id => !now.Contains(id)))
                issues.Add(new AgentUseIssue($"steps.{id}", $"Step {id} could no longer be reached from the start."));
        }

        return issues;
    }

    private static string Key(AgentUseIssue issue) => issue.Path + "\u0001" + issue.Message;

    private static HashSet<string> Reachable(string startId, IReadOnlyList<JsonObject> rules)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { startId.Trim() };
        var queue = new Queue<string>(seen);
        while (queue.Count > 0)
        {
            var current = queue.Dequeue();
            foreach (var rule in rules.Where(r => SameId(RuleFrom(r), current)))
            {
                var to = RuleTo(rule)?.Trim();
                if (to != null && seen.Add(to))
                    queue.Enqueue(to);
            }
        }

        return seen;
    }
}
