using System.Text.Json.Nodes;
using SaaSApp.Tools.RepairInboxLineCopies;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class LineCopyRepairTests
{
    private static readonly FormControl[] Controls =
    [
        new(1, "ctl_sizes", "Sizes", "TABLE", 0),
        new(2, "col_size", "Size", "SHORT_TEXT", 1, "size"),
        new(3, "col_note", "Note Text", "SHORT_TEXT", 1),
        new(4, "ctl_lines", "Line Item", "TABLE", 0),
        new(5, "col_desc", "Description", "SHORT_TEXT", 4),
        new(6, "col_qty", "Quantity", "NUMBER", 4),
        new(7, "ctl_tags", "Tags", "MULTI_SELECT", 0),
        new(8, "ctl_mail", "Contact", "SHORT_TEXT", 0),
    ];

    private const string Lines = """[{"col_desc":"Door","col_qty":"2"},{"col_desc":"Frame","col_qty":"1"}]""";

    private static string FormData(string sizes, string lines = Lines, string tags = """["a"]""") =>
        $$"""{"ctl_mail":"buyer@example.com","ctl_sizes":{{sizes}},"ctl_lines":{{lines}},"ctl_tags":{{tags}}}""";

    private static Func<FormControl, StoredValue> Stored(string? text) => _ => new StoredValue(true, text);

    private static RepairPlan Plan(string formData, string? stored) => LineCopyRepair.Plan(formData, Controls, Stored(stored));

    private static string Json(string? formData, string key) => JsonNode.Parse(formData!)![key]!.ToJsonString();

    [Fact]
    public void Restores_the_table_from_the_form_entry_under_column_json_ids()
    {
        var plan = Plan(FormData(Lines), """[{"size":"36","Note Text":"left"},{"size":"30","Note Text":""}]""");

        Assert.Equal("""[{"col_size":"36","col_note":"left"},{"col_size":"30","col_note":""}]""", Json(plan.FormDataJson, "ctl_sizes"));
        Assert.Equal(Lines, Json(plan.FormDataJson, "ctl_lines"));
        Assert.Equal("\"buyer@example.com\"", Json(plan.FormDataJson, "ctl_mail"));
        var finding = Assert.Single(plan.Findings);
        Assert.True(finding.Repaired);
        Assert.Equal("Sizes", finding.Label);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("[]")]
    public void Empties_the_table_when_the_form_entry_has_no_rows(string? stored)
    {
        var plan = Plan(FormData(Lines), stored);

        Assert.Equal("[]", Json(plan.FormDataJson, "ctl_sizes"));
    }

    [Fact]
    public void Keeps_a_string_value_a_string()
    {
        var asString = JsonValue.Create(Lines)!.ToJsonString();

        var plan = Plan(FormData(asString), """[{"size":"36"}]""");

        var value = JsonNode.Parse(plan.FormDataJson!)!["ctl_sizes"]!.GetValue<string>();
        Assert.Equal("""[{"col_size":"36"}]""", value);
    }

    [Fact]
    public void A_second_run_changes_nothing()
    {
        var first = Plan(FormData(Lines), """[{"size":"36"}]""");

        var second = Plan(first.FormDataJson!, """[{"size":"36"}]""");

        Assert.Null(second.FormDataJson);
        Assert.Empty(second.Findings);
    }

    [Theory]
    [InlineData("""[{"col_size":"36"}]""")]
    [InlineData("[]")]
    [InlineData("\"\"")]
    public void Leaves_a_clean_table_alone(string sizes)
    {
        var plan = Plan(FormData(sizes), """[{"size":"99"}]""");

        Assert.Null(plan.FormDataJson);
        Assert.Empty(plan.Findings);
    }

    [Theory]
    // Own and line-item cells together: the copy may hold the only record of an edit.
    [InlineData("""[{"col_desc":"Door","col_size":"36"}]""")]
    // Line-item cells that are no longer the same as the line table.
    [InlineData("""[{"col_desc":"Window","col_qty":"2"}]""")]
    public void Only_reports_rows_that_do_not_match_the_line_table(string sizes)
    {
        var plan = Plan(FormData(sizes), """[{"size":"36"}]""");

        Assert.Null(plan.FormDataJson);
        Assert.False(Assert.Single(plan.Findings).Repaired);
    }

    [Theory]
    [InlineData("""[{"col_desc":"Door","col_qty":"2"}]""")]
    [InlineData("""[{"Unknown":"x"}]""")]
    [InlineData("not rows")]
    public void Only_reports_when_the_form_entry_value_is_unusable(string stored)
    {
        var plan = Plan(FormData(Lines), stored);

        Assert.Null(plan.FormDataJson);
        Assert.False(Assert.Single(plan.Findings).Repaired);
    }

    [Fact]
    public void Only_reports_when_the_form_entry_is_missing()
    {
        var plan = LineCopyRepair.Plan(FormData(Lines), Controls, _ => StoredValue.Missing);

        Assert.Null(plan.FormDataJson);
        Assert.False(Assert.Single(plan.Findings).Repaired);
    }

    [Fact]
    public void Restores_an_overwritten_multi_select()
    {
        var plan = Plan(FormData("[]", tags: Lines), """["a","b"]""");

        Assert.Equal("""["a","b"]""", Json(plan.FormDataJson, "ctl_tags"));
    }

    [Fact]
    public void Only_reports_a_multi_select_the_form_entry_also_lost()
    {
        var plan = Plan(FormData("[]", tags: Lines), Lines);

        Assert.Null(plan.FormDataJson);
        Assert.False(Assert.Single(plan.Findings).Repaired);
    }

    [Fact]
    public void A_line_table_with_another_label_has_to_be_named()
    {
        var controls = Controls.Select(c => c.Id == 4 ? c with { Name = "Quote rows" } : c).ToList();

        var unnamed = LineCopyRepair.Plan(FormData(Lines), controls, Stored(null));
        var named = LineCopyRepair.Plan(FormData(Lines), controls, Stored(null), "ctl_lines");

        Assert.Empty(unnamed.Findings);
        Assert.Equal("[]", Json(named.FormDataJson, "ctl_sizes"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("not json")]
    [InlineData("[1]")]
    [InlineData("""{"ctl_sizes":[],"ctl_sizes":[]}""")]
    public void Ignores_form_data_it_cannot_read(string? formData)
    {
        var plan = LineCopyRepair.Plan(formData, Controls, Stored(null));

        Assert.Null(plan.FormDataJson);
        Assert.Empty(plan.Findings);
    }
}
