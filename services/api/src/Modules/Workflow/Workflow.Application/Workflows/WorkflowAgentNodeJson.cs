using System.Text.Json;
using System.Text.Json.Serialization;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Workflow.Application.Workflows;

/// <summary>
/// Reads the Agent node settings from the stored workflow designer JSON
/// (<c>Blocks[].Settings.agentNode</c>, contracts/agent-builder/node-settings.schema.json). Same approach as
/// <see cref="WorkflowApAgentJson"/>: parse the raw JSON, so other block settings are never touched.
/// </summary>
public static class WorkflowAgentNodeJson
{
    private static readonly JsonSerializerOptions ReadOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
    };

    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>Settings of the AGENT block with the given id (activity id). False when the block, or its agentNode, is missing or unreadable.</summary>
    public static bool TryRead(string? workflowJson, string? activityId, out AgentNodeSettings settings)
    {
        settings = new AgentNodeSettings();
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(activityId))
            return false;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            foreach (var (id, _, node) in EnumerateNodes(doc.RootElement))
            {
                if (!string.Equals(id, activityId.Trim(), StringComparison.OrdinalIgnoreCase))
                    continue;
                return TryParse(node, out settings);
            }
        }
        catch (JsonException)
        {
        }

        return false;
    }

    /// <summary>Every AGENT block with a readable agentNode: activity id -> settings (designer order).</summary>
    public static IReadOnlyDictionary<string, AgentNodeSettings> ReadAll(string? workflowJson)
    {
        var result = new Dictionary<string, AgentNodeSettings>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(workflowJson))
            return result;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            foreach (var (id, _, node) in EnumerateNodes(doc.RootElement))
            {
                if (!string.IsNullOrWhiteSpace(id) && TryParse(node, out var settings))
                    result[id!] = settings;
            }
        }
        catch (JsonException)
        {
        }

        return result;
    }

    /// <summary>Display name of the block (<c>Name</c>), for the summary row. Null when absent.</summary>
    public static string? ReadBlockName(string? workflowJson, string? activityId)
    {
        if (string.IsNullOrWhiteSpace(workflowJson) || string.IsNullOrWhiteSpace(activityId))
            return null;
        try
        {
            using var doc = JsonDocument.Parse(workflowJson);
            foreach (var (id, name, _) in EnumerateNodes(doc.RootElement))
            {
                if (string.Equals(id, activityId.Trim(), StringComparison.OrdinalIgnoreCase))
                    return name;
            }
        }
        catch (JsonException)
        {
        }

        return null;
    }

    public static string Serialize(AgentNodeSettings settings) =>
        JsonSerializer.Serialize(settings, WriteOptions);

    public static bool TryParse(JsonElement agentNode, out AgentNodeSettings settings)
    {
        settings = new AgentNodeSettings();
        if (agentNode.ValueKind != JsonValueKind.Object)
            return false;
        try
        {
            var parsed = agentNode.Deserialize<AgentNodeSettings>(ReadOptions);
            if (parsed == null)
                return false;
            settings = parsed;
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static IEnumerable<(string? Id, string? Name, JsonElement AgentNode)> EnumerateNodes(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object || !TryGet(root, out var blocks, "Blocks", "blocks")
            || blocks.ValueKind != JsonValueKind.Array)
            yield break;

        foreach (var block in blocks.EnumerateArray())
        {
            if (block.ValueKind != JsonValueKind.Object)
                continue;
            if (!TryGet(block, out var settings, "Settings", "settings") || settings.ValueKind != JsonValueKind.Object)
                continue;
            if (!TryGet(settings, out var node, "agentNode", "AgentNode") || node.ValueKind != JsonValueKind.Object)
                continue;
            string? id = TryGet(block, out var idEl, "Id", "id") && idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : null;
            string? name = TryGet(block, out var nameEl, "Name", "name") && nameEl.ValueKind == JsonValueKind.String ? nameEl.GetString() : null;
            yield return (id, name, node);
        }
    }

    private static bool TryGet(JsonElement obj, out JsonElement value, params string[] names)
    {
        foreach (var name in names)
        {
            if (obj.TryGetProperty(name, out value))
                return true;
        }

        value = default;
        return false;
    }
}
