using System.Text.Json;
using System.Text.Json.Nodes;

namespace SaaSApp.Tools.RepairInboxLineCopies;

/// <summary>One row of dbo."wFormControl".</summary>
public sealed record FormControl(int Id, string JsonId, string? Name, string? Type, int ParentId, string? ColumnName = null);

/// <summary>What the form entry (ezfb) holds for a control. <see cref="Found"/> is false when the entry or column is missing.</summary>
public sealed record StoredValue(bool Found, string? Text)
{
    public static readonly StoredValue Missing = new(false, null);
}

/// <summary>One field that holds line-item cells. <see cref="Repaired"/> false means it is only reported.</summary>
public sealed record Finding(string JsonId, string Label, bool Repaired, string Detail);

/// <summary><see cref="FormDataJson"/> is null when nothing changes.</summary>
public sealed record RepairPlan(string? FormDataJson, IReadOnlyList<Finding> Findings);

/// <summary>
/// Repairs a mailbox <c>form_data</c> copy in which an agent step wrote the line-item rows into another field.
/// A field is changed only when its rows are exactly the line-item table's rows (so none of its own columns
/// has a value) and the form entry holds a usable value for it. Everything else is reported and left alone.
/// </summary>
public static class LineCopyRepair
{
    public static RepairPlan Plan(
        string? formDataJson,
        IReadOnlyList<FormControl> controls,
        Func<FormControl, StoredValue> readStored,
        string? lineTableJsonId = null)
    {
        var nothing = new RepairPlan(null, []);
        if (ParseNode(formDataJson) is not JsonObject root)
            return nothing;

        var lineTables = controls.Where(c => IsTable(c) && IsLineTable(c, lineTableJsonId)).ToList();
        var lineTableIds = lineTables.Select(t => t.Id).ToHashSet();
        var lineKeys = controls.Where(c => lineTableIds.Contains(c.ParentId))
            .Select(c => c.JsonId)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (lineKeys.Count == 0)
            return nothing;

        var lineRows = new List<IReadOnlyList<string>>();
        foreach (var table in lineTables)
        {
            var key = FindKey(root, table.JsonId);
            if (key != null && ReadRows(root[key]) is { Count: > 0 } rows)
                lineRows.Add(Signature(rows));
        }

        var tableIds = controls.Where(IsTable).Select(c => c.Id).ToHashSet();
        var findings = new List<Finding>();
        var changed = false;
        foreach (var key in root.Select(p => p.Key).ToList())
        {
            var control = controls.FirstOrDefault(c => string.Equals(c.JsonId, key, StringComparison.OrdinalIgnoreCase));
            // Table columns are never keys of their own, and the line tables keep their rows.
            if (control is null || lineTableIds.Contains(control.Id) || tableIds.Contains(control.ParentId))
                continue;

            var current = root[key];
            if (ReadRows(current) is not { Count: > 0 } rows)
                continue;

            var used = rows.SelectMany(FilledCells).Select(c => c.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (!used.Overlaps(lineKeys))
                continue;

            var label = string.IsNullOrWhiteSpace(control.Name) ? control.JsonId : control.Name.Trim();
            void Report(string detail) => findings.Add(new Finding(control.JsonId, label, false, detail));

            if (!used.All(lineKeys.Contains))
            {
                Report("mixes line-item cells with other cells; check by hand");
                continue;
            }

            var signature = Signature(rows);
            if (!lineRows.Any(l => l.SequenceEqual(signature, StringComparer.Ordinal)))
            {
                Report("holds line-item cells that differ from the line-item table now; check by hand");
                continue;
            }

            var stored = readStored(control);
            if (!stored.Found)
            {
                Report("the form entry has no value to restore from");
                continue;
            }

            if (!TryRestore(control, controls, stored.Text, lineKeys, out var restored, out var problem))
            {
                Report(problem);
                continue;
            }

            // Keep the shape the row used: a JSON value, or that JSON inside a string.
            var wasString = current is JsonValue;
            root[key] = wasString && restored is not JsonValue ? JsonValue.Create(restored.ToJsonString()) : restored;
            changed = true;
            var after = restored is JsonArray array ? $"{array.Count} row(s)" : "a plain value";
            findings.Add(new Finding(control.JsonId, label, true, $"{rows.Count} line-item row(s) replaced by {after} from the form entry"));
        }

        return new RepairPlan(changed ? root.ToJsonString() : null, findings);
    }

    private static bool TryRestore(
        FormControl control,
        IReadOnlyList<FormControl> controls,
        string? stored,
        IReadOnlySet<string> lineKeys,
        out JsonNode restored,
        out string problem)
    {
        problem = string.Empty;
        var blank = string.IsNullOrWhiteSpace(stored);

        if (!IsTable(control))
        {
            var isList = control.Type?.Contains("MULTI", StringComparison.OrdinalIgnoreCase) == true;
            var parsed = ParseNode(stored);
            if (ReadRows(parsed) is { } storedRows && storedRows.SelectMany(FilledCells).Any(c => lineKeys.Contains(c.Key)))
            {
                restored = new JsonArray();
                problem = "the form entry holds the line items too; the original value is lost there";
                return false;
            }

            restored = blank
                ? isList ? new JsonArray() : JsonValue.Create(string.Empty)!
                : parsed is JsonArray list ? list : JsonValue.Create(stored)!;
            return true;
        }

        var result = new JsonArray();
        restored = result;
        if (blank)
            return true;

        if (ParseNode(stored) is not JsonArray array || ReadRows(array) is not { } entryRows || entryRows.Count != array.Count)
        {
            problem = "the form entry value is not a list of rows";
            return false;
        }

        var columns = controls.Where(c => c.ParentId == control.Id).ToList();
        foreach (var row in entryRows)
        {
            // The entry keys cells by column name; the inbox copy keys them by the column's jsonId.
            var mapped = new JsonObject();
            foreach (var (key, value) in row)
            {
                var column = FindColumn(columns, key);
                if (column is null)
                {
                    if (Text(value).Length == 0)
                        continue;
                    problem = "the form entry has a cell that matches no column of this table";
                    return false;
                }

                if (!mapped.ContainsKey(column.JsonId))
                    mapped[column.JsonId] = value?.DeepClone();
            }

            result.Add(mapped);
        }

        return true;
    }

    private static FormControl? FindColumn(IReadOnlyList<FormControl> columns, string key)
    {
        bool Same(string? candidate) => string.Equals(candidate?.Trim(), key.Trim(), StringComparison.OrdinalIgnoreCase);
        var exact = columns.FirstOrDefault(c => Same(c.JsonId))
            ?? columns.FirstOrDefault(c => Same(c.ColumnName))
            ?? columns.FirstOrDefault(c => Same(c.Name));
        if (exact != null)
            return exact;

        var wanted = Normalize(key);
        var close = columns.Where(c => Normalize(c.Name) == wanted || Normalize(c.ColumnName) == wanted).Take(2).ToList();
        return wanted.Length > 0 && close.Count == 1 ? close[0] : null;
    }

    private static bool IsTable(FormControl control) =>
        control.Type?.Contains("TABLE", StringComparison.OrdinalIgnoreCase) == true;

    private static bool IsLineTable(FormControl control, string? lineTableJsonId) =>
        string.IsNullOrWhiteSpace(lineTableJsonId)
            ? Normalize(control.Name) is "lineitem" or "lineitems"
            : string.Equals(control.JsonId, lineTableJsonId.Trim(), StringComparison.OrdinalIgnoreCase);

    private static string Normalize(string? value) =>
        new string((value ?? string.Empty).Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();

    private static string? FindKey(JsonObject root, string jsonId) =>
        root.Select(p => p.Key).FirstOrDefault(k => string.Equals(k, jsonId, StringComparison.OrdinalIgnoreCase));

    private static JsonNode? ParseNode(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            var node = JsonNode.Parse(json);
            // A repeated property only throws on first access, so touch the object here.
            if (node is JsonObject obj)
                _ = obj.Count;
            return node;
        }
        catch (Exception ex) when (ex is JsonException or ArgumentException)
        {
            return null;
        }
    }

    /// <summary>The value as table rows (an array of objects, possibly inside a string); null when it is anything else.</summary>
    private static List<JsonObject>? ReadRows(JsonNode? node)
    {
        if (node is JsonValue value && value.TryGetValue<string>(out var text))
            node = ParseNode(text);
        if (node is not JsonArray array)
            return null;

        var rows = array.OfType<JsonObject>().ToList();
        try
        {
            foreach (var row in rows)
                _ = row.Count;
        }
        catch (ArgumentException)
        {
            return null;
        }

        return rows.Count == array.Count ? rows : null;
    }

    private static IEnumerable<(string Key, string Value)> FilledCells(JsonObject row) =>
        row.Select(p => (p.Key, Value: Text(p.Value))).Where(c => c.Value.Length > 0);

    private static string Text(JsonNode? node) => node switch
    {
        null => string.Empty,
        JsonValue value when value.TryGetValue<string>(out var s) => s.Trim(),
        _ => node.ToJsonString(),
    };

    /// <summary>One line per row: its filled cells in key order. Equal signatures mean the same table content.</summary>
    private static IReadOnlyList<string> Signature(IReadOnlyList<JsonObject> rows) =>
        rows.Select(row => JsonSerializer.Serialize(
                FilledCells(row)
                    .Select(c => new[] { c.Key.ToLowerInvariant(), c.Value })
                    .OrderBy(c => c[0], StringComparer.Ordinal)))
            .ToList();
}
