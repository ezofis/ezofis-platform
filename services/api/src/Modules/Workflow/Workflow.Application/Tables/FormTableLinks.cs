using System.Text.Json;

namespace SaaSApp.Workflow.Application.Tables;

/// <summary>
/// Form fields filled from a table of Settings > Tables: the field saves <c>table:{id}</c> in
/// <c>settings.specific.masterFormId</c>, where a master form's id would be, and the table's column keys as its master columns.
/// </summary>
public static class FormTableLinks
{
    /// <summary>The tables a form's designer JSON reads, each with the columns the form uses.</summary>
    public static IReadOnlyDictionary<Guid, IReadOnlySet<string>> Read(string? formJson)
    {
        var links = new Dictionary<Guid, HashSet<string>>();
        // Most forms read no table: do not parse those.
        if (formJson?.Contains(SlaDataTable.IdPrefix, StringComparison.OrdinalIgnoreCase) == true)
        {
            using var doc = JsonDocument.Parse(formJson);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                using var inner = JsonDocument.Parse(root.GetString()!);
                Collect(inner.RootElement, links);
            }
            else
            {
                Collect(root, links);
            }
        }

        return links.ToDictionary(l => l.Key, l => (IReadOnlySet<string>)l.Value);
    }

    private static void Collect(JsonElement root, Dictionary<Guid, HashSet<string>> links)
    {
        var tableOfField = new Dictionary<string, Guid>(StringComparer.Ordinal);
        var labelOfField = new Dictionary<string, string>(StringComparer.Ordinal);
        var parents = new List<(Guid Table, string Field)>();
        var preselects = new List<(string Field, string Column)>();
        Visit(root);

        // "Pre-select from master" names a column of the table that another field reads.
        foreach (var (field, column) in preselects)
            if (tableOfField.TryGetValue(field, out var id))
                links[id].Add(column);

        // The row is picked by another field. One that reads no master is matched to the column with its label.
        foreach (var (table, field) in parents)
            if (!tableOfField.ContainsKey(field) && labelOfField.TryGetValue(field, out var label))
                links[table].Add(label);

        void Visit(JsonElement node)
        {
            if (node.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in node.EnumerateArray())
                    Visit(item);
                return;
            }

            if (node.ValueKind != JsonValueKind.Object)
                return;
            var fieldId = Text(node, "id");
            if (fieldId is not null && Text(node, "label") is { } label)
                labelOfField[fieldId] = label;
            if (node.TryGetProperty("settings", out var settings) && settings.ValueKind == JsonValueKind.Object
                && settings.TryGetProperty("specific", out var specific) && specific.ValueKind == JsonValueKind.Object)
            {
                if (ReadField(specific, links) is { } table)
                {
                    if (fieldId is not null)
                        tableOfField[fieldId] = table;
                    if (Text(specific, "masterFormParentColumn") is { } parent)
                        parents.Add((table, parent));
                }

                if (Text(specific, "masterPreselectSourceFieldId") is { } source && Text(specific, "masterPreselectColumn") is { } column)
                    preselects.Add((source, column));
            }

            foreach (var property in node.EnumerateObject())
                Visit(property.Value);
        }
    }

    private static Guid? ReadField(JsonElement specific, Dictionary<Guid, HashSet<string>> links)
    {
        if (!SlaDataTable.TryParse(Text(specific, "masterFormId"), out var id))
            return null;
        if (!links.TryGetValue(id, out var columns))
            links[id] = columns = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Add(columns, Text(specific, "masterFormColumn"));
        Add(columns, Text(specific, "masterTableColumn"));
        foreach (var list in new[] { "masterFormTableColumns", "masterFormConditionColumn" })
        {
            if (!specific.TryGetProperty(list, out var items) || items.ValueKind != JsonValueKind.Array)
                continue;
            foreach (var item in items.EnumerateArray())
                Add(columns, Text(item, "masterColumn"));
        }

        return id;
    }

    private static string? Text(JsonElement node, string name) =>
        node.ValueKind == JsonValueKind.Object && node.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
        && value.GetString()?.Trim() is { Length: > 0 } text
            ? text
            : null;

    private static void Add(HashSet<string> columns, string? column)
    {
        if (column is not null)
            columns.Add(column);
    }
}

/// <summary>What the caller may read of a table through a form's fields.</summary>
public interface IFormTableAccess
{
    /// <summary>
    /// Null when the caller may view the whole table. Otherwise the columns that saved forms read: people who fill in a form
    /// need those, also without rights on the table.
    /// </summary>
    Task<IReadOnlySet<string>?> LimitAsync(Guid tableId, CancellationToken cancellationToken = default);
}
