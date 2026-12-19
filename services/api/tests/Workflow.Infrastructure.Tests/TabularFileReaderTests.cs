using System.IO.Compression;
using System.Text;
using SaaSApp.Workflow.Infrastructure.Services.Tables;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class TabularFileReaderTests
{
    [Fact]
    public void Csv_reads_headers_quoted_cells_and_rows()
    {
        var csv = "Code,Name,Amount\r\nV1,\"Acme, Inc.\",12.5\r\nV2,\"Say \"\"hi\"\"\",\r\n";
        var sheet = TabularFileReader.Read(new MemoryStream(Encoding.UTF8.GetBytes(csv)), "vendors.csv", null);

        Assert.Equal(["Code", "Name", "Amount"], sheet.Headers);
        Assert.Equal(2, sheet.Rows.Count);
        Assert.Equal("Acme, Inc.", sheet.Rows[0][1]);
        Assert.Equal("Say \"hi\"", sheet.Rows[1][1]);
        Assert.Equal(string.Empty, sheet.Rows[1][2]);
    }

    [Fact]
    public void Xlsx_reads_shared_strings_numbers_and_gaps()
    {
        using var file = BuildXlsx(
            sheetXml: """
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
                  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
                  <row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>42</v></c></row>
                </sheetData></worksheet>
                """,
            sharedStrings: ["Code", "Amount", "V1"]);

        var sheet = TabularFileReader.Read(file, "data.xlsx", null);

        Assert.Equal(["Code", "Column 2", "Amount"], sheet.Headers);
        Assert.Single(sheet.Rows);
        Assert.Equal("V1", sheet.Rows[0][0]);
        Assert.Null(sheet.Rows[0][1]);
        Assert.Equal("42", sheet.Rows[0][2]);
    }

    // Styles: 0 none, 1 built-in date, 2 built-in date and time, 3.. the custom formats given here.
    private static string Styles(params string[] formats) => $"""
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <numFmts>{string.Concat(formats.Select((f, i) => $"<numFmt numFmtId=\"{164 + i}\" formatCode=\"{System.Security.SecurityElement.Escape(f)}\"/>"))}</numFmts>
          <cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>
          <cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/>{string.Concat(formats.Select((_, i) => $"<xf numFmtId=\"{164 + i}\"/>"))}</cellXfs>
        </styleSheet>
        """;

    private static string? ReadCell(string value, int style, string styles, string workbookPr = "")
    {
        using var file = BuildXlsx($"""
            <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
              <row r="1"><c r="A1" t="s"><v>0</v></c></row>
              <row r="2"><c r="A2" s="{style}"><v>{value}</v></c></row>
            </sheetData></worksheet>
            """, ["Value"], styles, workbookPr);
        return TabularFileReader.Read(file, "data.xlsx", null).Rows[0][0];
    }

    [Theory]
    [InlineData("46174", 1, "2026-06-01")]
    [InlineData("46174.395833333336", 2, "2026-06-01T09:30:00")]
    [InlineData("46174", 2, "2026-06-01")]
    [InlineData("1", 1, "1900-01-01")]
    [InlineData("61", 1, "1900-03-01")]
    [InlineData("46174", 0, "46174")] // a plain number stays a number
    [InlineData("-5", 1, "-5")]
    [InlineData("99999999", 1, "99999999")]
    public void Xlsx_reads_a_date_cell_as_a_date(string value, int style, string expected) =>
        Assert.Equal(expected, ReadCell(value, style, Styles()));

    [Theory]
    [InlineData("dd/mm/yyyy", true)]
    [InlineData("[$-409]d\\-mmm\\-yy;@", true)]
    [InlineData("mmmm", true)]
    [InlineData("#,##0.00", false)]
    [InlineData("[Red]0.00", false)]
    [InlineData("0 \"days\"", false)]
    [InlineData("0_d", false)]
    [InlineData("[h]:mm:ss", false)]
    [InlineData("h:mm", false)]
    public void Xlsx_tells_a_custom_date_format_from_a_number_format(string format, bool isDate) =>
        Assert.Equal(isDate ? "2026-06-01" : "46174", ReadCell("46174", 3, Styles(format)));

    [Fact]
    public void Xlsx_counts_from_1904_when_the_workbook_does() =>
        Assert.Equal("2026-06-01", ReadCell("44712", 1, Styles(), "<workbookPr date1904=\"1\"/>"));

    [Fact]
    public void Unknown_sheet_name_is_rejected()
    {
        using var file = BuildXlsx("""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>""", []);
        Assert.Throws<ArgumentException>(() => TabularFileReader.Read(file, "data.xlsx", "Missing"));
    }

    [Theory]
    [InlineData(new[] { "1", "2.5", "-3" }, "NUMBER")]
    [InlineData(new[] { "true", "FALSE" }, "BOOLEAN")]
    [InlineData(new[] { "a@example.com" }, "EMAIL")]
    [InlineData(new[] { "2026-01-31" }, "DATE")]
    [InlineData(new[] { "2026-01-31", "2026-01-31T09:30:00" }, "DATETIME")]
    [InlineData(new[] { "hello", "1" }, "TEXT")]
    public void GuessType_picks_the_narrowest_type(string[] values, string expected) =>
        Assert.Equal(expected, TabularFileReader.GuessType(values));

    private static MemoryStream BuildXlsx(string sheetXml, string[] sharedStrings, string? styles = null, string workbookPr = "")
    {
        var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            Write(zip, "xl/workbook.xml", $"""
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  {workbookPr}<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
                </workbook>
                """);
            Write(zip, "xl/_rels/workbook.xml.rels", """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/>
                </Relationships>
                """);
            Write(zip, "xl/sharedStrings.xml",
                "<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
                + string.Concat(sharedStrings.Select(s => $"<si><t>{s}</t></si>"))
                + "</sst>");
            if (styles is not null) Write(zip, "xl/styles.xml", styles);
            Write(zip, "xl/worksheets/sheet1.xml", sheetXml);
        }

        stream.Position = 0;
        return stream;
    }

    private static void Write(ZipArchive zip, string path, string content)
    {
        using var writer = new StreamWriter(zip.CreateEntry(path).Open(), Encoding.UTF8);
        writer.Write(content);
    }
}
