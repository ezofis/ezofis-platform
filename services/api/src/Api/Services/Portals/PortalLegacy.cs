using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Api.Services.Portals;

/// <summary>
/// The shape the web app saved per user before the portal API: an array of records (or <c>{portals}</c>, <c>{records}</c>,
/// or one record), each with a numeric <c>id</c>, and <c>settingsJson</c> / <c>contentJson</c> as JSON strings.
/// </summary>
public static class PortalLegacy
{
    public sealed record Parsed(IReadOnlyList<(long Number, JsonObject Record)> Portals, int Skipped);

    /// <summary>
    /// The live records of one saved blob. Deleted records are left out; records without a usable id, and repeats of an
    /// id (every reader took the first), are counted as skipped. The original blob is backed up whatever happens.
    /// </summary>
    public static Parsed Parse(string? portalJson)
    {
        var portals = new List<(long, JsonObject)>();
        var skipped = 0;
        JsonNode? root;
        try
        {
            root = string.IsNullOrWhiteSpace(portalJson) ? null : JsonNode.Parse(portalJson);
        }
        catch (JsonException)
        {
            return new Parsed(portals, 1);
        }

        if (root is JsonObject wrapper)
            root = wrapper["portals"] as JsonArray ?? wrapper["records"] as JsonArray ?? (JsonNode)wrapper;
        var items = root switch
        {
            JsonArray array => array.ToList(),
            JsonObject one when one.ContainsKey("id") || one.ContainsKey("settingsJson") || one.ContainsKey("contentJson") => [one],
            _ => [],
        };

        var seen = new HashSet<long>();
        foreach (var item in items)
        {
            if (item is not JsonObject record || !TryNumber(record["id"], out var number))
            {
                skipped++;
                continue;
            }

            if (record["isDeleted"] is JsonValue deleted && deleted.TryGetValue<bool>(out var isDeleted) && isDeleted)
                continue;
            if (!seen.Add(number))
            {
                skipped++;
                continue;
            }

            portals.Add((number, record.DeepClone().AsObject()));
        }

        return new Parsed(portals, skipped);
    }

    /// <summary>The blob the old code reads: the records of these portals.</summary>
    public static string ToBlob(IEnumerable<string> records) => "[" + string.Join(",", records) + "]";

    public static string Slugify(string? name)
    {
        var chars = (name ?? "").Trim().ToLowerInvariant().Select(c => char.IsAsciiLetterOrDigit(c) ? c : '-').ToArray();
        var slug = string.Join('-', new string(chars).Split('-', StringSplitOptions.RemoveEmptyEntries));
        if (slug.Length > 60)
            slug = slug[..60].TrimEnd('-');
        return slug.Length == 0 ? "portal" : slug;
    }

    /// <summary>A slug not in <paramref name="taken"/>: the name's, else with -2, -3, …</summary>
    public static string UniqueSlug(string? name, ISet<string> taken)
    {
        var slug = Slugify(name);
        var candidate = slug;
        for (var i = 2; !taken.Add(candidate); i++)
            candidate = $"{slug}-{i}";
        return candidate;
    }

    public static string Text(JsonNode? node) =>
        node switch
        {
            null => "",
            JsonValue v when v.TryGetValue<string>(out var s) => s,
            _ => node.ToJsonString(),
        };

    /// <summary><c>settingsJson</c> or <c>contentJson</c> of a record as an object (a copy).</summary>
    public static JsonObject Embedded(JsonObject record, string name)
    {
        var node = record[name];
        if (node is JsonObject o)
            return o.DeepClone().AsObject();
        try
        {
            return node is JsonValue v && v.TryGetValue<string>(out var s) && JsonNode.Parse(s) is JsonObject parsed ? parsed : new JsonObject();
        }
        catch (JsonException)
        {
            return new JsonObject();
        }
    }

    private static bool TryNumber(JsonNode? node, out long number)
    {
        number = 0;
        return node != null && long.TryParse(Text(node), out number) && number > 0;
    }
}
