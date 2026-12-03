using System.Text.Json;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>
/// Inbox / Sent / Completed formData: table cells stored by column name must come back under that
/// table's own column ids, even when the name repeats elsewhere in the form.
/// </summary>
public class MailboxTableCellKeyTests
{
    private static WorkflowLegacyMailboxQueryService.FormControlNode Control(
        int id, string jsonId, string name, int parent = 0, string? column = null) =>
        new(id, parent, jsonId, name, column);

    // A table with a column of the same name, then a second table repeating its column names.
    private static readonly WorkflowLegacyMailboxQueryService.FormControlNode[] Form =
    [
        Control(1, "main-table", "Item Colour"),
        Control(2, "main-colour", "Item Colour", parent: 1),
        Control(3, "main-size", "Item Size", parent: 1),
        Control(4, "main-material", "Item Material", parent: 1),
        Control(5, "main-width", "Item Width", parent: 1),
        Control(6, "spare-table", "Spare Parts"),
        Control(7, "spare-colour", "Item Colour", parent: 6),
        Control(8, "spare-size", "Item Size", parent: 6),
        Control(9, "spare-material", "Item Material", parent: 6),
        Control(10, "spare-width", "Item Width", parent: 6),
        Control(11, "contact", "Contact Email"),
    ];

    private static JsonElement Normalize(
        string formData, params WorkflowLegacyMailboxQueryService.FormControlNode[] form)
    {
        var json = WorkflowLegacyMailboxQueryService.NormalizeFormDataKeysToJsonId(
            formData, form.Length > 0 ? form : Form);
        using var doc = JsonDocument.Parse(json!);
        return doc.RootElement.Clone();
    }

    private static Dictionary<string, string> Cells(JsonElement row) =>
        row.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.ToString());

    [Fact]
    public void Column_named_like_its_table_gets_the_column_id()
    {
        var result = Normalize("""{"Item Colour":[{"Item Colour":"Red","Item Size":"10"}]}""");

        var row = Cells(result.GetProperty("main-table")[0]);
        Assert.Equal(new() { ["main-colour"] = "Red", ["main-size"] = "10" }, row);
    }

    [Fact]
    public void Tables_sharing_column_names_each_get_their_own_ids()
    {
        var result = Normalize("""
            {
              "main-table":[{"Item Colour":"Red","Item Size":"10","Item Material":"Steel","Item Width":"5"}],
              "spare-table":[{"Item Colour":"Blue","Item Size":"20","Item Material":"Wood","Item Width":"6"},
                            {"Item Colour":"Green","Item Size":"30","Item Material":"Brass","Item Width":"7"}],
              "Contact Email":"buyer@example.com"
            }
            """);

        Assert.Equal(
            new() { ["main-colour"] = "Red", ["main-size"] = "10", ["main-material"] = "Steel", ["main-width"] = "5" },
            Cells(result.GetProperty("main-table")[0]));
        Assert.Equal(
            new() { ["spare-colour"] = "Blue", ["spare-size"] = "20", ["spare-material"] = "Wood", ["spare-width"] = "6" },
            Cells(result.GetProperty("spare-table")[0]));
        Assert.Equal(
            new() { ["spare-colour"] = "Green", ["spare-size"] = "30", ["spare-material"] = "Brass", ["spare-width"] = "7" },
            Cells(result.GetProperty("spare-table")[1]));
        Assert.Equal("buyer@example.com", result.GetProperty("contact").GetString());
    }

    [Fact]
    public void Column_id_wins_over_its_label_copy_and_meta_keys_stay()
    {
        var result = Normalize(
            """{"spare-table":[{"Item Colour":"old","spare-colour":"Blue","_rowId":"r1","Contact Email":"a@example.com"}]}""");

        // A key that is no column of the table keeps the form-wide mapping.
        Assert.Equal(
            new() { ["spare-colour"] = "Blue", ["_rowId"] = "r1", ["contact"] = "a@example.com" },
            Cells(result.GetProperty("spare-table")[0]));
    }

    [Fact]
    public void Cells_stored_by_physical_column_name_get_the_column_id()
    {
        var result = Normalize(
            """{"Spare Parts":[{"Item_Colour":"Blue"}]}""",
            Control(1, "spare-table", "Spare Parts"),
            Control(2, "spare-colour", "Item Colour", parent: 1, column: "Item_Colour"));

        Assert.Equal("Blue", result.GetProperty("spare-table")[0].GetProperty("spare-colour").GetString());
    }

    [Fact]
    public void Wrapper_keys_pass_through_and_keep_the_table_columns()
    {
        var result = Normalize("""{"spare-table":{"rows":[{"Item Colour":"Blue"}]},"quote_2":{"Item Colour":"x"}}""");

        Assert.Equal("Blue", result.GetProperty("spare-table").GetProperty("rows")[0].GetProperty("spare-colour").GetString());
        // Outside any table the first control with the name still wins.
        Assert.Equal("x", result.GetProperty("quote_2").GetProperty("main-table").GetString());
    }

    // ---- Write side: what a request action stores when it posts rows back ----

    private static string SaveSpareRows(string rowsJson)
    {
        var columns = Form.Where(c => c.ParentId == 6)
            .Select(c => new WorkflowApAgentMoveNextService.FormControlRow(
                c.Id, c.JsonId, c.Name, "SHORT_TEXT", c.ParentId, c.ColumnName))
            .ToList();
        return WorkflowApAgentMoveNextService.NormalizeDynamicTableJson(rowsJson, columns);
    }

    [Fact]
    public void Rows_read_from_the_mailbox_save_back_with_every_value()
    {
        var read = Normalize("""{"spare-table":[{"Item Colour":"Blue","Item Size":"20","Item Material":"Wood","Item Width":"6"}]}""");

        using var saved = JsonDocument.Parse(SaveSpareRows(read.GetProperty("spare-table").GetRawText()));

        Assert.Equal(
            new() { ["Item Colour"] = "Blue", ["Item Size"] = "20", ["Item Material"] = "Wood", ["Item Width"] = "6" },
            Cells(saved.RootElement[0]));
    }

    [Fact]
    public void Cells_posted_under_another_tables_ids_are_saved_blank()
    {
        // The shape the old read side returned: the first table's ids on the second table's rows,
        // with one column the user filled in again.
        using var saved = JsonDocument.Parse(SaveSpareRows(
            """[{"main-table":"Blue","main-size":"20","main-material":"Wood","spare-width":"6"}]"""));

        Assert.Equal(
            new() { ["Item Colour"] = "", ["Item Size"] = "", ["Item Material"] = "", ["Item Width"] = "6" },
            Cells(saved.RootElement[0]));
    }

    [Fact]
    public void Row_with_only_foreign_ids_is_dropped()
    {
        // An all-blank result is not written over the stored table (ShouldSkipBlankEzfbTableWrite).
        Assert.Equal("[]", SaveSpareRows("""[{"main-table":"Blue","main-size":"20"}]"""));
    }
}
