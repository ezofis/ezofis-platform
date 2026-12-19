using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>
/// Reads the first row as headers and the rest as data from a .csv or .xlsx file, without a
/// spreadsheet library: .xlsx is a zip of XML parts (workbook, shared strings, one part per sheet).
/// Rows are read one at a time, so a file can have any number of them.
/// </summary>
public static partial class TabularFileReader
{
    public sealed record Sheet(IReadOnlyList<string> Headers, IReadOnlyList<IReadOnlyList<string?>> Rows);

    /// <summary>The header row, and the other rows read as they are asked for (once; the stream must stay open).</summary>
    public sealed record OpenSheet(IReadOnlyList<string> Headers, IEnumerable<IReadOnlyList<string?>> Rows);

    /// <summary>The whole file at once. For files of unknown size use <see cref="Open"/>.</summary>
    public static Sheet Read(Stream content, string fileName, string? sheetName)
    {
        var sheet = Open(content, fileName, sheetName);
        return new Sheet(sheet.Headers, sheet.Rows.ToList());
    }

    public static OpenSheet Open(Stream content, string fileName, string? sheetName)
    {
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        var records = ext switch
        {
            ".csv" or ".txt" => CsvRecords(content),
            ".xlsx" => XlsxRecords(content, sheetName),
            _ => throw new ArgumentException("Choose an Excel (.xlsx) or CSV file."),
        };

        var rows = records.Where(r => r.Any(v => !string.IsNullOrWhiteSpace(v))).GetEnumerator();
        try
        {
            if (!rows.MoveNext())
                throw new ArgumentException("The file is empty.");
            var headers = rows.Current
                .Select((h, i) => string.IsNullOrWhiteSpace(h) ? $"Column {i + 1}" : h!.Trim())
                .ToList();
            return new OpenSheet(headers, Rest(rows, headers.Count));
        }
        catch
        {
            rows.Dispose();
            throw;
        }
    }

    private static IEnumerable<IReadOnlyList<string?>> Rest(IEnumerator<List<string?>> rows, int columns)
    {
        using (rows)
        {
            while (rows.MoveNext())
            {
                var row = rows.Current;
                yield return Enumerable.Range(0, columns).Select(i => i < row.Count ? row[i]?.Trim() : null).ToList();
            }
        }
    }

    private static IEnumerable<List<string?>> CsvRecords(Stream content)
    {
        using var reader = new StreamReader(content, Encoding.UTF8, detectEncodingFromByteOrderMarks: true, 64 * 1024, leaveOpen: true);
        var row = new List<string?>();
        var cell = new StringBuilder();
        var inQuotes = false;
        int next;
        while ((next = reader.Read()) >= 0)
        {
            var c = (char)next;
            if (inQuotes)
            {
                if (c == '"' && reader.Peek() == '"') { cell.Append('"'); reader.Read(); }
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
                    yield return row;
                    row = [];
                    break;
                default: cell.Append(c); break;
            }
        }

        if (cell.Length > 0 || row.Count > 0)
        {
            row.Add(cell.ToString());
            yield return row;
        }
    }

    private static readonly XNamespace Main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    private static IEnumerable<List<string?>> XlsxRecords(Stream content, string? sheetName)
    {
        using var buffer = content.CanSeek ? null : TempFile();
        if (buffer is not null)
        {
            content.CopyTo(buffer);
            buffer.Position = 0;
        }

        using var zip = new ZipArchive(buffer ?? content, ZipArchiveMode.Read, leaveOpen: true);

        XNamespace rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        XNamespace pkgRel = "http://schemas.openxmlformats.org/package/2006/relationships";

        var workbook = LoadXml(zip, "xl/workbook.xml") ?? throw new ArgumentException("The Excel file has no workbook.");
        var sheets = workbook.Descendants(Main + "sheet").ToList();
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

        var shared = Elements(zip, "xl/sharedStrings.xml", "si")?
            .Select(si => string.Concat(si.Descendants(Main + "t").Select(t => t.Value)))
            .ToList() ?? [];

        var dateStyles = DateStyles(LoadXml(zip, "xl/styles.xml"));
        var from1904 = (string?)workbook.Descendants(Main + "workbookPr").FirstOrDefault()?.Attribute("date1904") is "1" or "true";

        var rows = Elements(zip, sheetPath, "row") ?? throw new ArgumentException("The Excel sheet could not be read.");
        foreach (var rowEl in rows)
        {
            var row = new List<string?>();
            foreach (var c in rowEl.Elements(Main + "c"))
            {
                var index = ColumnIndex((string?)c.Attribute("r"), row.Count);
                while (row.Count < index) row.Add(null);
                var type = (string?)c.Attribute("t");
                var raw = c.Element(Main + "v")?.Value;
                string? value = type switch
                {
                    "s" when int.TryParse(raw, out var si) && si >= 0 && si < shared.Count => shared[si],
                    "inlineStr" => string.Concat(c.Descendants(Main + "t").Select(t => t.Value)),
                    "b" => raw == "1" ? "true" : "false",
                    null or "n" when dateStyles.Contains((int?)c.Attribute("s") ?? 0) => DateText(raw, from1904),
                    _ => raw,
                };
                row.Add(value);
            }

            yield return row;
        }
    }

    /// <summary>Excel keeps a date as a number; only the cell's style says that it is one. These are the styles that do.</summary>
    private static HashSet<int> DateStyles(XDocument? styles)
    {
        if (styles is null) return [];
        var custom = styles.Descendants(Main + "numFmts").Elements(Main + "numFmt")
            .Where(f => IsDateFormat((string?)f.Attribute("formatCode") ?? string.Empty))
            .Select(f => (int?)f.Attribute("numFmtId") ?? -1)
            .ToHashSet();
        return styles.Descendants(Main + "cellXfs").Elements(Main + "xf")
            .Select((xf, i) => (Style: i, Format: (int?)xf.Attribute("numFmtId") ?? 0))
            // Built-in date formats: 14-17 and 22, and 27-31, 36, 50-54, 57 and 58 in East Asian versions.
            .Where(x => custom.Contains(x.Format) || x.Format is (>= 14 and <= 17) or 22 or (>= 27 and <= 31) or 36 or (>= 50 and <= 54) or 57 or 58)
            .Select(x => x.Style)
            .ToHashSet();
    }

    /// <summary>A format with a day, month or year. One with only a time or a duration is not a date.</summary>
    private static bool IsDateFormat(string code)
    {
        var plain = FormatLiterals().Replace(code, string.Empty).Split(';')[0].ToLowerInvariant();
        return plain.Contains('d') || plain.Contains('y') || (plain.Contains('m') && !plain.Contains('h') && !plain.Contains('s'));
    }

    // Quoted text, [colours, conditions and durations], and the character after \, _ or *.
    [GeneratedRegex("\"[^\"]*\"|\\[[^\\]]*\\]|[\\\\_*].")]
    private static partial Regex FormatLiterals();

    /// <summary>46174 → 2026-06-01, with the time when there is one. A number that is no date stays as it is.</summary>
    private static string? DateText(string? raw, bool from1904)
    {
        const double maxSerial = 2958466; // the day after 9999-12-31
        if (!double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var serial)) return raw;
        if (from1904) serial += 1462;
        else if (serial < 60) serial += 1; // Excel counts a 29 February 1900 that never was
        if (serial < 2 || serial >= maxSerial) return raw;

        var date = DateTime.FromOADate(serial).AddMilliseconds(500);
        date = date.AddTicks(-(date.Ticks % TimeSpan.TicksPerSecond));
        return date.ToString(date.TimeOfDay == TimeSpan.Zero ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture);
    }

    /// <summary>The part's elements of one name, read one at a time; null when the file has no such part.</summary>
    private static IEnumerable<XElement>? Elements(ZipArchive zip, string path, string name)
    {
        var entry = FindEntry(zip, path);
        return entry is null ? null : Read();

        IEnumerable<XElement> Read()
        {
            using var stream = entry.Open();
            using var reader = XmlReader.Create(stream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit });
            reader.MoveToContent();
            while (!reader.EOF)
            {
                // ReadFrom leaves the reader on the node after the element.
                if (reader.NodeType == XmlNodeType.Element && reader.LocalName == name && reader.NamespaceURI == Main.NamespaceName)
                    yield return (XElement)XNode.ReadFrom(reader);
                else
                    reader.Read();
            }
        }
    }

    /// <summary>A temporary file that deletes itself when closed, to hold a file of any size.</summary>
    public static FileStream TempFile() => new(
        Path.Combine(Path.GetTempPath(), $"ezofis-table-{Guid.NewGuid():N}.tmp"),
        FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920, FileOptions.DeleteOnClose | FileOptions.Asynchronous);

    public static IReadOnlyList<string> ListXlsxSheets(Stream content)
    {
        using var zip = new ZipArchive(content, ZipArchiveMode.Read, leaveOpen: true);
        return LoadXml(zip, "xl/workbook.xml")?.Descendants(Main + "sheet")
            .Select(s => (string?)s.Attribute("name") ?? string.Empty)
            .Where(n => n.Length > 0)
            .ToList() ?? [];
    }

    private static XDocument? LoadXml(ZipArchive zip, string path)
    {
        var entry = FindEntry(zip, path);
        if (entry is null) return null;
        using var stream = entry.Open();
        return XDocument.Load(stream);
    }

    private static ZipArchiveEntry? FindEntry(ZipArchive zip, string path) =>
        zip.GetEntry(path) ?? zip.Entries.FirstOrDefault(e => string.Equals(e.FullName, path, StringComparison.OrdinalIgnoreCase));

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

    /// <summary>Guesses a column type from sample values.</summary>
    public static string GuessType(IEnumerable<string?> values)
    {
        var sample = values.Where(v => !string.IsNullOrWhiteSpace(v)).Take(200).ToList();
        if (sample.Count == 0) return "TEXT";
        if (sample.All(v => v!.TrimStart().StartsWith('['))) return "TABLE";
        if (sample.All(v => decimal.TryParse(v, NumberStyles.Any, CultureInfo.InvariantCulture, out _))) return "NUMBER";
        if (sample.All(v => v is "true" or "false" or "TRUE" or "FALSE")) return "BOOLEAN";
        if (sample.All(v => v!.Contains('@') && v.Contains('.'))) return "EMAIL";
        if (sample.All(v => DateTime.TryParse(v, CultureInfo.InvariantCulture, DateTimeStyles.None, out _)))
            return sample.Any(v => DateTime.TryParseExact(v, "yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)) ? "DATETIME" : "DATE";
        return "TEXT";
    }
}
