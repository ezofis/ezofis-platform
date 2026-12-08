using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Application.Forms;

/// <summary>
/// Server copy of the form builder's "Between two other Time fields" rule
/// (<c>settings.validation.timeLimitType = FROM_FIELDS</c>): a Time field, or a
/// Time column of a table, must lie between the values of two other Time
/// fields (e.g. a shift's start and end, filled from a master table). A range
/// that ends before it starts runs overnight (19:00–07:00).
/// </summary>
public static class FormTimeRangeRules
{
    /// <summary>The first broken rule as a message, or null when every limited time is in range.</summary>
    public static string? FindViolation(string? formJson, IReadOnlyDictionary<string, string>? values)
    {
        if (string.IsNullOrWhiteSpace(formJson) || values is null || values.Count == 0)
            return null;

        JsonNode? root;
        try { root = JsonNode.Parse(formJson); }
        catch { return null; }

        var fields = (root?["panels"] as JsonArray ?? new JsonArray())
            .OfType<JsonObject>()
            .SelectMany(p => (p["fields"] as JsonArray ?? new JsonArray()).OfType<JsonObject>())
            .ToList();

        string? ValueOf(string? fieldId)
        {
            if (string.IsNullOrWhiteSpace(fieldId)) return null;
            var field = fields.FirstOrDefault(f => Str(f, "id") == fieldId);
            foreach (var key in new[] { fieldId, Str(field, "label") })
            {
                if (string.IsNullOrWhiteSpace(key)) continue;
                var hit = values.FirstOrDefault(v => v.Key.Equals(key, StringComparison.OrdinalIgnoreCase));
                if (hit.Key != null) return hit.Value;
            }
            return null;
        }

        foreach (var field in fields)
        {
            var type = Str(field, "type")?.ToUpperInvariant();
            if (type == "TIME")
            {
                var error = Check(field, ValueOf(Str(field, "id")), ValueOf, Str(field, "label"));
                if (error != null) return error;
            }
            else if (type is "TABLE" or "DYNAMIC_TABLE")
            {
                var columns = (field["settings"]?["specific"]?["tableColumns"] as JsonArray ?? new JsonArray())
                    .OfType<JsonObject>()
                    .Where(c => Str(c, "type")?.ToUpperInvariant() == "TIME")
                    .ToList();
                if (columns.Count == 0) continue;
                JsonArray? rows;
                try { rows = JsonNode.Parse(ValueOf(Str(field, "id")) ?? "[]") as JsonArray; }
                catch { continue; }
                foreach (var row in (rows ?? new JsonArray()).OfType<JsonObject>())
                foreach (var col in columns)
                {
                    var cell = row[Str(col, "id") ?? ""]?.ToString() ?? row[Str(col, "name") ?? ""]?.ToString();
                    var error = Check(col, cell, ValueOf, $"{Str(field, "label")}: {Str(col, "name") ?? Str(col, "label")}");
                    if (error != null) return error;
                }
            }
        }
        return null;
    }

    private static string? Check(JsonObject control, string? value, Func<string?, string?> valueOf, string? label)
    {
        var v = control["settings"]?["validation"] as JsonObject;
        if (Str(v, "timeLimitType") != "FROM_FIELDS") return null;
        var t = Minutes(value);
        var start = valueOf(Str(v, "timeRangeStartFieldId"));
        var end = valueOf(Str(v, "timeRangeEndFieldId"));
        var s = Minutes(start);
        var e = Minutes(end);
        if (t is null || s is null || e is null) return null;
        var inRange = s <= e ? t >= s && t <= e : t >= s || t <= e;
        return inRange ? null : $"\"{label}\" must be between {start![..5]} and {end![..5]}.";
    }

    private static int? Minutes(string? hhmm)
    {
        if (string.IsNullOrWhiteSpace(hhmm)) return null;
        var parts = hhmm.Trim().Split(':');
        return parts.Length >= 2 && int.TryParse(parts[0], out var h) && int.TryParse(parts[1][..Math.Min(2, parts[1].Length)], out var m)
            ? h * 60 + m
            : null;
    }

    private static string? Str(JsonObject? o, string key) => o?[key] is JsonValue jv ? jv.ToString() : null;
}
