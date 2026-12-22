using System.IO.Compression;
using System.Text;
using SaaSApp.Workflow.Application.Tables;
using SaaSApp.Workflow.Infrastructure.Services.Tables;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>A TABLE column takes its rows from the sheet that carries its name, linked to the main sheet by the Unique column.</summary>
public sealed class DataTableLineItemSheetTests
{
    private static readonly DataTableColumnDto[] Inner =
    [
        new("item", "Item", "TEXT", false),
        new("qty", "Qty", "NUMBER", false),
    ];

    private static DataTableDto Table(bool unique = true) => new(
        Guid.NewGuid(), "PO", null,
        [
            new DataTableColumnDto("po", "PO Number", "TEXT", false, IsKey: unique),
            new DataTableColumnDto("lines", "Line Item", "TABLE", false, Columns: Inner),
        ],
        new DataTableSourceDto("MANUAL", null, null, null, null, 0),
        [], 0, null, null, DateTime.UtcNow, null, null, DateTime.UtcNow, null,
        new DataTablePermissionsDto(true, true, true, true, true));

    [Fact]
    public void Line_rows_are_grouped_under_the_main_row_with_the_same_unique_value()
    {
        using var file = Workbook(
            ("Data", [["PO Number"], ["PO-1"], ["PO-2"]]),
            ("Line Item", [["po number", "Item", "Qty", "Other"], ["PO-1", "Bolt", "10", "x"], [" po-1 ", "Nut", "5", "x"], ["PO-2", "Screw", "2", "x"], ["", "Orphan", "1", "x"]]));

        var lines = DataTableService.LoadLineItems(Table(), file, "po.xlsx");

        Assert.NotNull(lines);
        var groups = lines!["lines"];
        Assert.Equal(2, groups.Count);
        Assert.Equal(2, groups["po-1"].Count);
        Assert.Equal("Bolt", groups["po-1"][0]["item"]);
        Assert.Equal(10m, groups["po-1"][0]["qty"]);
        Assert.Equal("Nut", groups["po-1"][1]["item"]);
        Assert.Single(groups["po-2"]);
    }

    [Fact]
    public void A_file_without_the_sheet_has_no_line_items()
    {
        using var file = Workbook(("Data", [["PO Number"], ["PO-1"]]));
        Assert.Null(DataTableService.LoadLineItems(Table(), file, "po.xlsx"));
    }

    [Fact]
    public void A_csv_has_no_line_items()
    {
        using var file = new MemoryStream(Encoding.UTF8.GetBytes("PO Number\nPO-1\n"));
        Assert.Null(DataTableService.LoadLineItems(Table(), file, "po.csv"));
    }

    [Fact]
    public void The_sheet_needs_the_unique_column_to_link_its_lines()
    {
        using var file = Workbook(("Data", [["PO Number"], ["PO-1"]]), ("Line Item", [["Item", "Qty"], ["Bolt", "1"]]));
        var ex = Assert.Throws<ArgumentException>(() => DataTableService.LoadLineItems(Table(), file, "po.xlsx"));
        Assert.Contains("PO Number", ex.Message);
    }

    [Fact]
    public void A_line_item_sheet_needs_a_unique_column_on_the_table()
    {
        using var file = Workbook(("Data", [["PO Number"], ["PO-1"]]), ("Line Item", [["PO Number", "Item"], ["PO-1", "Bolt"]]));
        var ex = Assert.Throws<ArgumentException>(() => DataTableService.LoadLineItems(Table(unique: false), file, "po.xlsx"));
        Assert.Contains("Unique", ex.Message);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_line_item_sheet_left_blank_is_ignored(bool unique)
    {
        using var file = Workbook(("Data", [["PO Number"], ["PO-1"]]), ("Line Item", [["PO Number", "Item", "Qty"]]));
        Assert.Null(DataTableService.LoadLineItems(Table(unique), file, "po.xlsx"));
    }

    private static MemoryStream Workbook(params (string Name, string[][] Rows)[] sheets)
    {
        var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            Write(zip, "xl/workbook.xml",
                "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>"
                + string.Concat(sheets.Select((s, i) => $"<sheet name=\"{s.Name}\" sheetId=\"{i + 1}\" r:id=\"rId{i + 1}\"/>"))
                + "</sheets></workbook>");
            Write(zip, "xl/_rels/workbook.xml.rels",
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + string.Concat(sheets.Select((_, i) => $"<Relationship Id=\"rId{i + 1}\" Target=\"worksheets/sheet{i + 1}.xml\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\"/>"))
                + "</Relationships>");
            for (var i = 0; i < sheets.Length; i++)
                Write(zip, $"xl/worksheets/sheet{i + 1}.xml",
                    "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>"
                    + string.Concat(sheets[i].Rows.Select((row, r) =>
                        $"<row r=\"{r + 1}\">" + string.Concat(row.Select((cell, c) =>
                            $"<c r=\"{(char)('A' + c)}{r + 1}\" t=\"inlineStr\"><is><t>{cell}</t></is></c>")) + "</row>"))
                    + "</sheetData></worksheet>");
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
