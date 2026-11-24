using System.Text.Json;
using System.Text.Json.Nodes;
using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Services;

/// <summary>
/// Turns the OCR <c>tableResult</c> into values for the repository's TABLE fields.
/// A table field's value is a JSON array of row objects keyed by the field's column names,
/// e.g. <c>[{"Description":"Red onion","Quantity":"5.000"}]</c>, which the folder screens show as a table.
/// </summary>
internal static class OcrTableResultMapper
{
    private static readonly string[] RowListKeys = { "rows", "data", "items", "values", "lineItems", "line_items" };
    private static readonly string[] TableNameKeys = { "name", "tableName", "table_name", "table", "title" };

    /// <summary>
    /// The OCR field list with one entry per table field that has rows (type TABLE, value = rows JSON).
    /// An entry the OCR already returned under that name is replaced.
    /// </summary>
    public static IReadOnlyList<UploadIndexFieldDto>? Merge(
        IReadOnlyList<UploadIndexFieldDto>? ocrFieldList,
        string? rawOcrJson,
        IReadOnlyList<RepositoryFieldDto> repositoryFields)
    {
        var tableFields = repositoryFields
            .Where(f => OcrFieldParameterBuilder.IsTableDataType(f.DataType))
            .ToList();
        if (tableFields.Count == 0)
            return ocrFieldList;

        var tables = ReadTables(rawOcrJson, ocrFieldList, tableFields);
        if (tables.Count == 0)
            return ocrFieldList;

        var merged = (ocrFieldList ?? Array.Empty<UploadIndexFieldDto>())
            .Where(f => !tables.ContainsKey(f.Name))
            .ToList();
        foreach (var field in tableFields)
        {
            if (tables.TryGetValue(field.Name, out var rowsJson))
                merged.Add(new UploadIndexFieldDto(field.Name, rowsJson, "TABLE"));
        }

        return merged;
    }

    /// <summary>Table field name → rows JSON, for each table field the OCR returned rows for.</summary>
    internal static Dictionary<string, string> ReadTables(
        string? rawOcrJson,
        IReadOnlyList<UploadIndexFieldDto>? ocrFieldList,
        IReadOnlyList<RepositoryFieldDto> tableFields)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var found = new List<(string? Name, JsonArray Rows)>();

        var root = ParseObject(rawOcrJson);
        var tableResult = root?["tableResult"] ?? root?["TableResult"] ?? root?["table_result"];
        CollectTables(tableResult, found);

        // Some replies put the rows on the table's own entry in ocrResult instead.
        if (ocrFieldList != null)
        {
            foreach (var field in ocrFieldList)
            {
                if (tableFields.Any(t => NameEquals(t.Name, field.Name))
                    && ParseNode(field.Value) is JsonArray rowsFromField)
                {
                    found.Add((field.Name, rowsFromField));
                }
            }
        }

        if (root?["ocrResult"] is JsonArray ocrResult)
        {
            foreach (var item in ocrResult.OfType<JsonObject>())
            {
                var name = item["name"]?.GetValueKind() == JsonValueKind.String ? item["name"]!.GetValue<string>() : null;
                if (name != null && tableFields.Any(t => NameEquals(t.Name, name)) && item["value"] is JsonArray rows)
                    found.Add((name, rows));
            }
        }

        foreach (var field in tableFields)
        {
            var rows = found.FirstOrDefault(t => NameEquals(t.Name, field.Name)).Rows;
            // One table field and one unnamed (or differently named) table: that table is this field's.
            if (rows == null && tableFields.Count == 1 && found.Count == 1)
                rows = found[0].Rows;
            if (rows == null)
                continue;

            var columns = OcrFieldParameterBuilder.ReadTableColumnNames(field.OptionsJson);
            var normalized = NormalizeRows(rows, columns, ReadNumberColumnNames(field.OptionsJson));
            if (normalized.Count > 0)
                result[field.Name] = normalized.ToJsonString();
        }

        return result;
    }

    private static void CollectTables(JsonNode? node, List<(string? Name, JsonArray Rows)> found)
    {
        switch (node)
        {
            case JsonValue value when value.GetValueKind() == JsonValueKind.String:
                CollectTables(ParseNode(value.GetValue<string>()), found);
                return;

            case JsonObject obj:
                CollectFromObject(obj, found);
                return;

            case JsonArray array when array.Count > 0:
                // [ {row}, {row} ]: rows of one unnamed table.
                if (array.All(item => item is JsonObject o && !LooksLikeTableEntry(o)))
                {
                    found.Add((null, array));
                    return;
                }

                foreach (var item in array)
                    CollectTables(item, found);
                return;
        }
    }

    private static void CollectFromObject(JsonObject obj, List<(string? Name, JsonArray Rows)> found)
    {
        // { "name": "Line Items", "rows": [ … ] }
        var rows = RowListKeys.Select(k => obj[k]).OfType<JsonArray>().FirstOrDefault();
        if (rows != null)
        {
            var name = TableNameKeys
                .Select(k => obj[k])
                .FirstOrDefault(n => n?.GetValueKind() == JsonValueKind.String)
                ?.GetValue<string>();
            found.Add((name, rows));
            return;
        }

        // { "Line Items": [ … ] }
        foreach (var (key, value) in obj)
        {
            if (value is JsonArray tableRows)
                found.Add((key, tableRows));
        }
    }

    private static bool LooksLikeTableEntry(JsonObject obj) =>
        RowListKeys.Any(k => obj[k] is JsonArray)
        || obj.Any(p => p.Value is JsonArray);

    /// <summary>
    /// Rows as objects keyed by the configured column names (matched ignoring case, spaces and
    /// punctuation), in column order. Values are kept as text; empty rows are dropped.
    /// </summary>
    internal static JsonArray NormalizeRows(
        JsonArray rows,
        IReadOnlyList<string> columns,
        IReadOnlySet<string>? numberColumns = null)
    {
        var output = new JsonArray();
        foreach (var row in rows)
        {
            JsonObject? source = row switch
            {
                JsonObject o => o,
                JsonArray cells when columns.Count > 0 => CellsToObject(cells, columns),
                _ => null
            };
            if (source == null)
                continue;

            var normalized = new JsonObject();
            var used = new HashSet<string>(StringComparer.Ordinal);
            foreach (var column in columns)
            {
                var match = source.FirstOrDefault(p => !used.Contains(p.Key) && KeyEquals(p.Key, column));
                if (match.Key != null)
                {
                    used.Add(match.Key);
                    var cell = ToCellValue(match.Value);
                    if (numberColumns?.Contains(column) == true && cell is JsonValue text)
                        cell = JsonValue.Create(CleanNumber(text.GetValue<string>()));
                    normalized[column] = cell;
                }
                else
                {
                    normalized[column] = null;
                }
            }

            // With no columns set, keep whatever the OCR returned.
            if (columns.Count == 0)
            {
                foreach (var (key, value) in source)
                    normalized[key] = ToCellValue(value);
            }

            if (normalized.Any(p => p.Value != null && !string.IsNullOrWhiteSpace(p.Value.ToString())))
                output.Add(normalized);
        }

        CleanNumberLikeColumns(output, columns, numberColumns);
        return output;
    }

    /// <summary>
    /// Text columns that hold numbers on this document (e.g. a Quantity column set up as Short Text):
    /// when at least one cell is a plain number and every other cell becomes one after <see cref="CleanNumber"/>,
    /// the cleaned values are used. Columns with real text (descriptions, codes with letters) are left alone.
    /// </summary>
    private static void CleanNumberLikeColumns(JsonArray rows, IReadOnlyList<string> columns, IReadOnlySet<string>? numberColumns)
    {
        foreach (var column in columns)
        {
            if (numberColumns?.Contains(column) == true)
                continue;

            var cells = rows.OfType<JsonObject>()
                .Select(row => row[column] is JsonValue v && v.GetValueKind() == JsonValueKind.String ? (row, v.GetValue<string>()) : (row, null))
                .Where(c => !string.IsNullOrWhiteSpace(c.Item2))
                .Select(c => (Row: c.row, Text: c.Item2!))
                .ToList();
            if (cells.Count == 0
                || !cells.Any(c => IsPlainNumber(c.Text))
                || !cells.All(c => IsPlainNumber(CleanNumber(c.Text))))
                continue;

            foreach (var (row, text) in cells)
            {
                var cleaned = CleanNumber(text);
                if (cleaned != text)
                    row[column] = JsonValue.Create(cleaned);
            }
        }
    }

    private static bool IsPlainNumber(string value)
    {
        var text = value.Trim();
        return text.Length > 0
               && text.Any(char.IsDigit)
               && text.All(c => char.IsDigit(c) || c is '.' or ',' or '-');
    }

    private static readonly HashSet<string> NumberColumnTypes =
        new(StringComparer.OrdinalIgnoreCase) { "NUMBER", "DECIMAL", "CURRENCY", "AMOUNT" };

    /// <summary>Names of the table's number columns (columns[].type NUMBER and similar).</summary>
    internal static IReadOnlySet<string> ReadNumberColumnNames(string? optionsJson)
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        if (ParseObject(optionsJson)?["columns"] is not JsonArray columns)
            return names;
        foreach (var column in columns.OfType<JsonObject>())
        {
            var name = column["name"]?.GetValueKind() == JsonValueKind.String ? column["name"]!.GetValue<string>().Trim() : null;
            var type = column["type"]?.GetValueKind() == JsonValueKind.String ? column["type"]!.GetValue<string>() : null;
            if (!string.IsNullOrEmpty(name) && type != null && NumberColumnTypes.Contains(type.Trim()))
                names.Add(name);
        }
        return names;
    }

    /// <summary>
    /// Fixes the usual OCR letter/digit mix-ups in a number: "O300" → "0.300" (a "0." read as one letter O),
    /// "1O.5" → "10.5", "l2" → "12". Anything that is not a number with a few misread letters stays as it is.
    /// </summary>
    internal static string CleanNumber(string value)
    {
        var text = value.Trim();
        if (text.Length < 2 || !text.Any(char.IsDigit))
            return value;

        // Leading "O" + digits with no separator: the "0." was read as an O.
        if ((text[0] == 'O' || text[0] == 'o') && text.Skip(1).All(char.IsDigit))
            return "0." + text[1..];

        const string misread = "OoIl|";
        if (!text.Any(c => misread.Contains(c))
            || !text.All(c => char.IsDigit(c) || c is '.' or ',' or '-' || misread.Contains(c)))
            return value;

        return new string(text.Select(c => c switch
        {
            'O' or 'o' => '0',
            'I' or 'l' or '|' => '1',
            _ => c
        }).ToArray());
    }

    private static JsonObject CellsToObject(JsonArray cells, IReadOnlyList<string> columns)
    {
        var obj = new JsonObject();
        for (var i = 0; i < columns.Count && i < cells.Count; i++)
            obj[columns[i]] = cells[i]?.DeepClone();
        return obj;
    }

    private static JsonNode? ToCellValue(JsonNode? value) => value switch
    {
        null => null,
        JsonValue v when v.GetValueKind() == JsonValueKind.Null => null,
        JsonValue v when v.GetValueKind() == JsonValueKind.String => JsonValue.Create(v.GetValue<string>().Trim()),
        JsonValue v => JsonValue.Create(v.ToJsonString()),
        _ => JsonValue.Create(value.ToJsonString())
    };

    private static bool NameEquals(string? a, string? b) =>
        a != null && b != null && string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);

    private static bool KeyEquals(string key, string column) =>
        string.Equals(Simplify(key), Simplify(column), StringComparison.Ordinal);

    private static string Simplify(string value) =>
        new(value.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());

    private static JsonObject? ParseObject(string? json) => ParseNode(json) as JsonObject;

    private static JsonNode? ParseNode(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        var trimmed = json.Trim();
        if (!trimmed.StartsWith('{') && !trimmed.StartsWith('['))
            return null;
        try
        {
            return JsonNode.Parse(trimmed);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
