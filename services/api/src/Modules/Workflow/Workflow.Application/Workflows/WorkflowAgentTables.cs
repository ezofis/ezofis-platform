using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Agent steps that read a master (a PO master, a vendor master) from a table of Settings > Tables: the step saves
/// <c>table:{id}</c> in <c>agentNode.recordSources</c>, where a master form's id would be.
/// </summary>
public static class WorkflowAgentTables
{
    /// <summary>Names of the agent steps in the designer JSON that read the table (the step id when a step has no name).</summary>
    public static IReadOnlyList<string> StepsReading(string? workflowJson, Guid tableId) =>
        WorkflowAgentNodeJson.ReadAll(workflowJson)
            .Where(step => step.Value.RecordSources?.Values.Any(
                source => SlaDataTable.TryParse(source, out var id) && id == tableId) == true)
            .Select(step => WorkflowAgentNodeJson.ReadBlockName(workflowJson, step.Key) is { Length: > 0 } name ? name : step.Key)
            .ToList();

    /// <summary>The tables the agent steps in the designer JSON read their masters from.</summary>
    public static IReadOnlySet<Guid> TablesRead(string? workflowJson)
    {
        var ids = new HashSet<Guid>();
        foreach (var source in WorkflowAgentNodeJson.ReadAll(workflowJson).Values.SelectMany(s => s.RecordSources?.Values ?? Enumerable.Empty<string>()))
            if (SlaDataTable.TryParse(source, out var id)) ids.Add(id);
        return ids;
    }
}
