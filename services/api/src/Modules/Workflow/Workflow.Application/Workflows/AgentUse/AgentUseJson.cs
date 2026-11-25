using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Application.Workflows.AgentUse;

/// <summary>
/// Case-insensitive access to stored workflow designer JSON. The editor writes camelCase (<c>blocks</c>, <c>settings</c>), older and test
/// definitions PascalCase (<c>Blocks</c>, <c>Settings</c>); both are read, and a value is written back under the key it already has.
/// </summary>
public static class AgentUseJson
{
    public static JsonNode? Get(JsonObject? obj, params string[] names)
    {
        if (obj == null)
            return null;
        foreach (var name in names)
        {
            foreach (var (key, value) in obj)
            {
                if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                    return value;
            }
        }

        return null;
    }

    public static string? Str(JsonObject? obj, params string[] names)
    {
        var node = Get(obj, names);
        if (node is not JsonValue value)
            return null;
        if (value.TryGetValue<string>(out var s))
            return s;
        if (value.TryGetValue<int>(out var i))
            return i.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (value.TryGetValue<long>(out var l))
            return l.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (value.TryGetValue<double>(out var d))
            return d.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return null;
    }

    public static double? Num(JsonObject? obj, params string[] names)
    {
        var node = Get(obj, names);
        if (node is not JsonValue value)
            return null;
        if (value.TryGetValue<double>(out var d))
            return d;
        if (value.TryGetValue<int>(out var i))
            return i;
        if (value.TryGetValue<long>(out var l))
            return l;
        return value.TryGetValue<string>(out var s) && double.TryParse(s, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var p) ? p : null;
    }

    /// <summary>Sets <paramref name="name"/> under the key that already exists for it (any casing), else adds it as given.</summary>
    public static void Set(JsonObject obj, string name, JsonNode? value)
    {
        foreach (var (key, _) in obj.ToList())
        {
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
            {
                obj[key] = value;
                return;
            }
        }

        obj[name] = value;
    }

    public static JsonArray? Blocks(JsonNode? root) => Get(root as JsonObject, "blocks") as JsonArray;
    public static JsonArray? Rules(JsonNode? root) => Get(root as JsonObject, "rules") as JsonArray;

    public static IEnumerable<JsonObject> Objects(JsonArray? array) => array == null ? Enumerable.Empty<JsonObject>() : array.OfType<JsonObject>();

    public static string? Id(JsonObject block) => Str(block, "id");
    public static string Type(JsonObject block) => (Str(block, "type") ?? string.Empty).Trim().ToUpperInvariant();
    public static JsonObject? Settings(JsonObject block) => Get(block, "settings") as JsonObject;
    public static JsonObject? AgentNode(JsonObject block) => Get(Settings(block), "agentNode") as JsonObject;

    /// <summary>The step's display name: <c>settings.label</c> (editor), else <c>Name</c>, else its id.</summary>
    public static string StepName(JsonObject block)
    {
        var label = Str(Settings(block), "label");
        if (!string.IsNullOrWhiteSpace(label))
            return label.Trim();
        var name = Str(block, "name");
        return !string.IsNullOrWhiteSpace(name) ? name.Trim() : Id(block) ?? "step";
    }

    public static string? RuleFrom(JsonObject rule) => Str(rule, "fromBlockId");
    public static string? RuleTo(JsonObject rule) => Str(rule, "toBlockId");
    public static string RuleAction(JsonObject rule) => Str(rule, "proceedAction", "action") ?? string.Empty;

    /// <summary>True when the block uses PascalCase keys (<c>Id</c>), as older and hand-written definitions do.</summary>
    public static bool IsPascal(JsonObject obj) => obj.Any(p => p.Key == "Id") && !obj.Any(p => p.Key == "id");

    public static bool SameId(string? a, string? b) =>
        a != null && b != null && string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
}
