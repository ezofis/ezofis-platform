using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml.Linq;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Reads the first row as headers and the rest as data from a .csv or .xlsx file, without a
/// spreadsheet library: .xlsx is a zip of XML parts (workbook, shared strings, one part per sheet).
/// </summary>
public static class TabularFileReader
{
    public const int MaxRows = 50_000;

    public sealed record Sheet(IReadOnlyList<string> Headers, IReadOnlyList<IReadOnlyList<string?>> Rows);

    public static Sheet Read(Stream content, string fileName, string? sheetName)
    {
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        return ext switch
        {
            ".csv" or ".txt" => ReadCsv(content),
            ".xlsx" => ReadXlsx(content, sheetName),
            _ => throw new ArgumentException("Choose an Excel (.xlsx) or CSV file."),
        };
    }

    public static Sheet ReadCsv(Stream content)
    {
        using var reader = new StreamReader(content, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        var text = reader.ReadToEnd();
        var records = ParseCsv(text);
        return ToSheet(records);
    }

    private static List<List<string?>> ParseCsv(string text)
    {
        var records = new List<List<string?>>();
        var row = new List<string?>();
        var cell = new StringBuilder();
        var inQuotes = false;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (inQuotes)
            {
                if (c == '"' && i + 1 < text.Length && text[i + 1] == '"') { cell.Append('"'); i++; }
                else if (c == '"') inQuotes = false;
                else cell.Append(c);
                continue;
            }

            switch (c)
            {
                case '"': inQuotes = true; break;
                case ',': row.Add(cell.ToString()); cell.Clear(); break;
                case '\r': break;
                case '\n':
                    row.Add(cell.ToString()); cell.Clear();
                    records.Add(row); row = [];
                    if (records.Count > MaxRows) return records;
                    break;
                default: cell.Append(c); break;
            }
        }

        if (cell.Length > 0 || row.Count > 0)
        {
            row.Add(cell.ToString());
            records.Add(row);
        }

        return records;
    }

    public static Sheet ReadXlsx(Stream content, string? sheetName)
    {
        using var buffer = new MemoryStream();
        content.CopyTo(buffer);
        buffer.Position = 0;
        using var zip = new ZipArchive(buffer, ZipArchiveMode.Read);

        XNamespace main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        XNamespace rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        XNamespace pkgRel = "http://schemas.openxmlformats.org/package/2006/relationships";

        var workbook = LoadXml(zip, "xl/workbook.xml") ?? throw new ArgumentException("The Excel file has no workbook.");
        var sheets = workbook.Descendants(main + "sheet").ToList();
        if (sheets.Count == 0)
            throw new ArgumentException("The Excel file has no sheets.");

        var sheet = string.IsNullOrWhiteSpace(sheetName)
            ? sheets[0]
            : sheets.FirstOrDefault(s => string.Equals((string?)s.Attribute("name"), sheetName.Trim(), StringComparison.OrdinalIgnoreCase))
              ?? throw new ArgumentException($"Sheet \"{sheetName}\" was not found in the file.");

        var relId = (string?)sheet.Attribute(rel + "id");
        var rels = LoadXml(zip, "xl/_rels/workbook.xml.rels");
        var target = rels?.Descendants(pkgRel + "Relationship")
            .FirstOrDefault(r => (string?)r.Attribute("Id") == relId)?.Attribute("Target")?.Value
            ?? "worksheets/sheet1.xml";
        var sheetPath = target.StartsWith('/') ? target.TrimStart('/') : "xl/" + target;

        var shared = LoadXml(zip, "xl/sharedStrings.xml")?
            .Descendants(main + "si")
            .Select(si => string.Concat(si.Descendants(main + "t").Select(t => t.Value)))
            .ToList() ?? [];

        var sheetXml = LoadXml(zip, sheetPath) ?? throw new ArgumentException("The Excel sheet could not be read.");
        var records = new List<List<string?>>();
        foreach (var rowEl in sheetXml.Descendants(main + "row"))
        {
            var row = new List<string?>();
            foreach (var c in rowEl.Elements(main + "c"))
            {
                var index = ColumnIndex((string?)c.Attribute("r"), row.Count);
                while (row.Count < index) row.Add(null);
                var type = (string?)c.Attribute("t");
                var raw = c.Element(main + "v")?.Value;
                string? value = type switch
                {
                    "s" when int.TryParse(raw, out var si) && si >= 0 && si < shared.Count => shared[si],
                    "inlineStr" => string.Concat(c.Descendants(main + "t").Select(t => t.Value)),
                    "b" => raw == "1" ? "true" : "false",
                    _ => raw,
                };
                row.Add(value);
            }

            records.Add(row);
            if (records.Count > MaxRows) break;
        }

        return ToSheet(records);
    }

    public static IReadOnlyList<string> ListXlsxSheets(Stream content)
    {
        using var zip = new ZipArchive(content, ZipArchiveMode.Read, leaveOpen: true);
        XNamespace main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        return LoadXml(zip, "xl/workbook.xml")?.Descendants(main + "sheet")
            .Select(s => (string?)s.Attribute("name") ?? string.Empty)
            .Where(n => n.Length > 0)
            .ToList() ?? [];
    }

    private static XDocument? LoadXml(ZipArchive zip, string path)
    {
        var entry = zip.GetEntry(path) ?? zip.Entries.FirstOrDefault(e => string.Equals(e.FullName, path, StringComparison.OrdinalIgnoreCase));
        if (entry is null) return null;
        using var stream = entry.Open();
        return XDocument.Load(stream);
    }

    /// <summary>"C12" → 2 (zero-based). Falls back to the next position when the reference is missing.</summary>
    private static int ColumnIndex(string? cellRef, int fallback)
    {
        if (string.IsNullOrEmpty(cellRef)) return fallback;
        var index = 0;
        foreach (var ch in cellRef)
        {
            if (!char.IsLetter(ch)) break;
            index = index * 26 + (char.ToUpperInvariant(ch) - 'A' + 1);
        }

        return index > 0 ? index - 1 : fallback;
    }

    private static Sheet ToSheet(List<List<string?>> records)
    {
        var nonEmpty = records.Where(r => r.Any(v => !string.IsNullOrWhiteSpace(v))).ToList();
        if (nonEmpty.Count == 0)
            throw new ArgumentException("The file is empty.");

        var headers = nonEmpty[0]
            .Select((h, i) => string.IsNullOrWhiteSpace(h) ? $"Column {i + 1}" : h!.Trim())
            .ToList();
        var rows = nonEmpty.Skip(1).Take(MaxRows)
            .Select(r => (IReadOnlyList<string?>)Enumerable.Range(0, headers.Count)
                .Select(i => i < r.Count ? r[i]?.Trim() : null)
                .ToList())
            .ToList();
        return new Sheet(headers, rows);
    }

    /// <summary>Guesses a column type from sample values.</summary>
    public static string GuessType(IEnumerable<string?> values)
    {
        var sample = values.Where(v => !string.IsNullOrWhiteSpace(v)).Take(200).ToList();
        if (sample.Count == 0) return "TEXT";
        if (sample.All(v => v!.TrimStart().StartsWith('['))) return "TABLE";
        if (sample.All(v => decimal.TryParse(v, NumberStyles.Any, CultureInfo.InvariantCulture, out _))) return "NUMBER";
        if (sample.All(v => v is "true" or "false" or "TRUE" or "FALSE")) return "BOOLEAN";
        if (sample.All(v => v!.Contains('@') && v.Contains('.'))) return "EMAIL";
        if (sample.All(v => DateTime.TryParse(v, CultureInfo.InvariantCulture, DateTimeStyles.None, out _))) return "DATE";
        return "TEXT";
    }
}
