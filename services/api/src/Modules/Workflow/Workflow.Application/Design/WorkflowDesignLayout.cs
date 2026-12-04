using System.Text.Json.Nodes;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>Places the steps left to right by their distance from the start, so the workflow editor shows a tidy graph.</summary>
public static class WorkflowDesignLayout
{
    private const int Left = 80;
    private const int Top = 200;
    private const int Column = 400;
    private const int Row = 180;

    public static void Apply(WorkflowDesignDocument document)
    {
        var blocks = document.Blocks.Where(b => Id(b) != null).ToList();
        var depth = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var order = new List<string>();
        var queue = new Queue<string>();
        foreach (var start in blocks.Where(b => WorkflowDesignDocument.PlainType(b) == WorkflowStepTypes.Start))
        {
            depth[Id(start)!] = 0;
            queue.Enqueue(Id(start)!);
        }

        while (queue.Count > 0)
        {
            var current = queue.Dequeue();
            order.Add(current);
            foreach (var to in document.Outgoing(current).Select(RuleTo))
            {
                if (to != null && !depth.ContainsKey(to) && document.FindBlock(to) != null)
                {
                    depth[to] = depth[current] + 1;
                    queue.Enqueue(to);
                }
            }
        }

        // Ends stay at the right of everything; steps nothing leads to go in the first column, below the start.
        var last = depth.Count == 0 ? 1 : depth.Values.Max();
        foreach (var block in blocks)
        {
            var id = Id(block)!;
            if (!depth.ContainsKey(id))
            {
                depth[id] = 0;
                order.Add(id);
            }

            if (WorkflowDesignDocument.PlainType(block) == WorkflowStepTypes.End)
                depth[id] = Math.Max(last, 1);
        }

        var rows = new Dictionary<int, int>();
        foreach (var id in order)
        {
            var block = document.FindBlock(id);
            if (block == null)
                continue;
            var column = depth[id];
            var row = rows.GetValueOrDefault(column);
            rows[column] = row + 1;
            Set(block, "left", Left + column * Column);
            Set(block, "top", Top + row * Row);
        }

        Set(document.Root, "layoutVersion", 2);
    }
}
