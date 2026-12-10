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
    [InlineData(new[] { "hello", "1" }, "TEXT")]
    public void GuessType_picks_the_narrowest_type(string[] values, string expected) =>
        Assert.Equal(expected, TabularFileReader.GuessType(values));

    private static MemoryStream BuildXlsx(string sheetXml, string[] sharedStrings)
    {
        var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            Write(zip, "xl/workbook.xml", """
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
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
