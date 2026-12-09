using System.Text.Json.Nodes;
using static SaaSApp.Workflow.Application.Workflows.AgentUse.AgentUseJson;

namespace SaaSApp.Workflow.Application.Design;

/// <summary>
/// Places steps for the workflow editor. A workflow nobody has placed yet (a new one) is laid out left to right by distance from
/// the start. Once steps have positions they are kept, as the user arranged them: only a step without one (just added) is
/// placed, one column right of the step that leads to it, and the steps after it move one column right to make room.
/// </summary>
public static class WorkflowDesignLayout
{
    private const int Left = 80;
    private const int Top = 200;
    private const int Column = 400;
    private const int Row = 180;

    public static void Apply(WorkflowDesignDocument document)
    {
        var blocks = document.Blocks.Where(b => Id(b) != null).ToList();
        if (!blocks.Any(IsPlaced))
        {
            LayoutAll(document);
            return;
        }

        foreach (var block in blocks.Where(b => !IsPlaced(b)).ToList())
            PlaceNew(document, blocks, block);
        Set(document.Root, "layoutVersion", 2);
    }

    private static double Num(JsonObject block, string name) =>
        double.TryParse(block[name]?.ToString(), System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out var value) ? value : 0;

    /// <summary>The API adds steps at 0,0; anything else was placed by the editor or by an earlier layout.</summary>
    private static bool IsPlaced(JsonObject block) => Num(block, "left") != 0 || Num(block, "top") != 0;

    private static void PlaceAt(JsonObject block, double left, double top)
    {
        Set(block, "left", (int)Math.Round(left));
        Set(block, "top", (int)Math.Round(top));
    }

    private static void PlaceNew(WorkflowDesignDocument document, List<JsonObject> blocks, JsonObject block)
    {
        var id = Id(block)!;
        var before = document.Rules.Where(r => SameId(RuleTo(r), id))
            .Select(r => document.FindBlock(RuleFrom(r)))
            .FirstOrDefault(b => b != null && IsPlaced(b));
        if (before == null)
        {
            // Nothing placed leads here: below everything, in the first column.
            PlaceAt(block, Left, blocks.Where(IsPlaced).Max(b => Num(b, "top")) + Row);
            return;
        }

        var left = Num(before, "left") + Column;
        var top = Num(before, "top");

        // Make room: the placed steps this one leads to (and the ones after them) move one column right.
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { id };
        var queue = new Queue<string>(new[] { id });
        while (queue.Count > 0)
        {
            foreach (var to in document.Outgoing(queue.Dequeue()).Select(RuleTo))
            {
                var next = document.FindBlock(to);
                if (to == null || next == null || !seen.Add(to))
                    continue;
                queue.Enqueue(to);
                if (IsPlaced(next) && Num(next, "left") >= left - Column / 2)
                    PlaceAt(next, Num(next, "left") + Column, Num(next, "top"));
            }
        }

        PlaceAt(block, left, top);
    }

    /// <summary>Every step left to right by its distance from the start.</summary>
    private static void LayoutAll(WorkflowDesignDocument document)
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
