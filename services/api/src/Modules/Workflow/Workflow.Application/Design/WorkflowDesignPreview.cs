using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.AgentUse;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

public sealed record DesignPathStep(string StepId, string Name, string Type, string? WayOut, string Why);

public sealed record DesignPath(IReadOnlyList<DesignPathStep> Path, string? EndsAt, IReadOnlyList<string> Warnings);

/// <summary>Walks the path a sample request would take. Pure: no I/O, nothing is created and no agent runs.</summary>
public static class WorkflowDesignPreview
{
    private const int MaxSteps = 50;

    public static DesignPath Run(JsonObject root, IReadOnlyList<AgentUseFormControl>? controls, DesignSample? sample)
    {
        var document = new WorkflowDesignDocument((JsonObject)root.DeepClone(), controls);
        var warnings = new List<string>();
        var path = new List<DesignPathStep>();
        var values = Values(sample, controls, warnings);
        var decisions = new Dictionary<string, string>(sample?.Decisions ?? new(), StringComparer.OrdinalIgnoreCase);
        var current = document.Blocks.FirstOrDefault(b => WorkflowDesignDocument.PlainType(b) == WorkflowStepTypes.Start);
        if (current == null)
            return new DesignPath(path, null, new[] { "The workflow has no start step." });

        for (var n = 0; n < MaxSteps; n++)
        {
            var id = Id(current)!;
            var name = StepName(current);
            var type = WorkflowDesignDocument.PlainType(current);
            if (type == WorkflowStepTypes.End)
            {
                path.Add(new DesignPathStep(id, name, type, null, "The request is finished."));
                return new DesignPath(path, id, warnings);
            }

            var outgoing = document.Outgoing(id);
            var (rule, why) = Choose(root, id, type, name, outgoing, values, decisions, warnings);
            path.Add(new DesignPathStep(id, name, type, rule == null ? null : RuleAction(rule), why));
            var next = rule == null ? null : document.FindBlock(RuleTo(rule));
            if (next == null)
            {
                warnings.Add($"The path stops at \"{name}\".");
                return new DesignPath(path, null, warnings);
            }

            current = next;
        }

        warnings.Add($"The path did not end after {MaxSteps} steps: the workflow loops for this sample.");
        return new DesignPath(path, null, warnings);
    }

    private static (JsonObject? Rule, string Why) Choose(
        JsonObject root, string id, string type, string name, List<JsonObject> outgoing,
        IReadOnlyDictionary<string, string> values, IReadOnlyDictionary<string, string> decisions, List<string> warnings)
    {
        JsonObject? ByLabel(string label) => outgoing.FirstOrDefault(r => string.Equals(RuleAction(r).Trim(), label.Trim(), StringComparison.OrdinalIgnoreCase));

        if (outgoing.Count == 0)
            return (null, "No way out.");
        if (decisions.TryGetValue(id, out var decided) || decisions.TryGetValue(name, out decided))
        {
            var chosen = ByLabel(decided);
            if (chosen != null)
                return (chosen, "As given in the sample's decisions.");
            warnings.Add($"\"{name}\" has no way out named {decided}.");
            return (null, "The decision in the sample does not exist.");
        }

        if (type == WorkflowStepTypes.Condition)
        {
            if (!WorkflowConditionJson.TryRead(root.ToJsonString(), id, out var config) || config == null || !config.Standard)
            {
                warnings.Add($"\"{name}\" cannot be checked in a preview; the {WorkflowStepTypes.Satisfied} way is shown.");
                return (ByLabel(WorkflowStepTypes.Satisfied) ?? outgoing[0], "Not checked.");
            }

            try
            {
                var outcome = WorkflowConditionEvaluator.Evaluate(config, field => values.TryGetValue(field, out var v) ? new[] { v } : Array.Empty<string>());
                return (ByLabel(outcome.Review), outcome.Reason);
            }
            catch (WorkflowConditionConfigException ex)
            {
                warnings.Add($"\"{name}\": {ex.Message}");
                return (null, "The condition cannot be checked.");
            }
        }

        if (outgoing.Count == 1)
            return (outgoing[0], "The only way out.");
        var main = WorkflowStepTypes.MainWaysOut(type).Select(ByLabel).FirstOrDefault(r => r != null) ?? outgoing[0];
        warnings.Add($"\"{name}\" has several ways out; {RuleAction(main)} is shown. Set decisions in the sample to follow another.");
        return (main, "The main way out.");
    }

    private static Dictionary<string, string> Values(DesignSample? sample, IReadOnlyList<AgentUseFormControl>? controls, List<string> warnings)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, element) in sample?.Fields ?? new())
        {
            var text = element.ValueKind switch
            {
                JsonValueKind.String => element.GetString() ?? string.Empty,
                JsonValueKind.Null or JsonValueKind.Undefined => string.Empty,
                _ => element.GetRawText(),
            };
            var control = controls?.FirstOrDefault(c => string.Equals(c.Id, key, StringComparison.OrdinalIgnoreCase))
                          ?? controls?.FirstOrDefault(c => string.Equals(c.Label, key, StringComparison.OrdinalIgnoreCase));
            if (controls != null && control == null)
                warnings.Add($"The form has no field \"{key}\".");
            values[control?.Id ?? key] = text;
        }

        return values;
    }
}
