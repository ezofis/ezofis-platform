using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Agent Builder P4-5: form schema derivation, dry-run preview, and the extra mapping checks.</summary>
public sealed class AgentMappingEditorTests
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    /// <summary>A purchase-request-like form with a number, a date, a calculated total, an externally sourced choice and a table.</summary>
    internal static List<AgentFormControl> Form() =>
    [
        new(1, 0, "c_vendor", "Vendor", "SHORT_TEXT", null, "Vendor", Required: true),
        new(2, 0, "c_amount", "Amount", "NUMBER", null, "Amount"),
        new(3, 0, "c_needed", "Needed by", "DATE", null, "Needed by"),
        new(4, 0, "c_category", "Category", "SINGLE_SELECT", null, "Category", Options: ["Hardware", "Software", "Travel"]),
        new(5, 0, "c_cost_center", "Cost centre", "SINGLE_SELECT", null, "Cost centre", OptionsExternal: true),
        new(6, 0, "c_total", "Total", "CALCULATED", null, "Total"),
        new(7, 0, "c_notes", "Notes", "LONG_TEXT", null, "Notes"),
        new(8, 0, "c_items", "Items", "DYNAMIC_TABLE", null, "Items"),
        new(9, 8, "k_name", "Item", "SHORT_TEXT", null, "Item"),
        new(10, 8, "k_qty", "Qty", "NUMBER", null, "Qty"),
        new(11, 8, "k_product", "Product", "SINGLE_SELECT", null, "Product", OptionsExternal: true),
        new(12, 8, "k_sub", "Subtotal", "CALCULATED", null, "Subtotal"),
        new(13, 0, "c_ref", "Reference", "SHORT_TEXT", null, "Reference"),
    ];

    private static AgentNodeSettings Node(params AgentMappingEntry[] entries) => new()
    {
        AgentSlug = "purchase-triage",
        Form = new AgentNodeForm { FormId = "f1", Mapping = entries.ToList() },
    };

    private static JsonElement Json(string text)
    {
        using var doc = JsonDocument.Parse(text);
        return doc.RootElement.Clone();
    }

    private static AgentMappingEntry Field(string path, string control) => new() { Path = path, Kind = "field", ControlJsonId = control };

    // ---- derive ----

    [Fact]
    public void Derive_lists_types_options_computed_and_tables()
    {
        var schema = AgentMappingEditor.DeriveSchema("f1", Form());
        var byId = schema.Fields.ToDictionary(f => f.ControlJsonId);

        Assert.Equal(["c_vendor", "c_amount", "c_needed", "c_category", "c_cost_center", "c_total", "c_notes", "c_items", "c_ref"], schema.Fields.Select(f => f.ControlJsonId).ToArray());
        Assert.Equal("number", byId["c_amount"].ValueType);
        Assert.Equal("date", byId["c_needed"].ValueType);
        Assert.True(byId["c_vendor"].Required);
        Assert.Equal(["Hardware", "Software", "Travel"], byId["c_category"].Options);
        Assert.Equal("list", byId["c_category"].OptionsSource);
        Assert.Equal("external", byId["c_cost_center"].OptionsSource);
        Assert.Null(byId["c_cost_center"].Options);
        Assert.True(byId["c_total"].Computed);

        var items = byId["c_items"];
        Assert.Equal("table", items.Kind);
        Assert.Equal(["k_name", "k_qty", "k_product", "k_sub"], items.Columns!.Select(c => c.ColumnJsonId).ToArray());
        Assert.Equal("external", items.Columns![2].OptionsSource); // product column fed by a catalog: options not readable here
        Assert.True(items.Columns![3].Computed);
    }

    [Fact]
    public void Derive_json_schema_marks_computed_and_required_and_offers_agent_only_fields()
    {
        var schema = AgentMappingEditor.DeriveSchema("f1", Form());
        var props = schema.JsonSchema.GetProperty("properties");
        Assert.Equal("number", props.GetProperty("c_amount").GetProperty("type").GetString());
        Assert.Equal("date", props.GetProperty("c_needed").GetProperty("format").GetString());
        Assert.True(props.GetProperty("c_total").GetProperty("x-computed").GetBoolean());
        Assert.Equal(3, props.GetProperty("c_category").GetProperty("enum").GetArrayLength());
        Assert.Equal("array", props.GetProperty("c_items").GetProperty("type").GetString());
        Assert.Equal(["c_vendor"], schema.JsonSchema.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray());
        Assert.Equal(["confidence", "insight", "summary", "status", "outcome", "finished_at"], schema.AgentFields.Select(a => a.Path).ToArray());
    }

    [Fact]
    public void Derive_matches_the_contract_fixture()
    {
        var schema = AgentMappingEditor.DeriveSchema("f1", Form());
        var actual = JsonSerializer.Serialize(new { formId = schema.FormId, fields = schema.Fields, agentFields = schema.AgentFields, jsonSchema = schema.JsonSchema }, new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true });
        var path = Path.Combine(AgentOutputMapperTests.Fixtures(), "mapping-editor", "form-schema.purchase.json");
        if (Environment.GetEnvironmentVariable("UPDATE_FIXTURES") == "1")
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, actual + "\n");
        }

        Assert.Equal(JsonSerializer.Serialize(JsonDocument.Parse(File.ReadAllText(path)).RootElement), JsonSerializer.Serialize(JsonDocument.Parse(actual).RootElement));
    }

    // ---- preview ----

    [Fact]
    public void Preview_shows_the_value_per_control_and_why_nothing_is_written()
    {
        var node = Node(
            Field("vendor", "c_vendor"), Field("amount", "c_amount"), Field("category", "c_category"),
            Field("total", "c_total"), Field("note", "c_notes"), Field("missing", "c_ref"), Field("x", "no_such_control"));
        var output = Json("""{"vendor":"Example Supplies","amount":1250.5,"category":"Furniture","total":9,"note":null}""");

        var p = AgentMappingEditor.Preview(node, output, Form());
        var rows = p.Rows.ToDictionary(r => r.Path);

        Assert.Equal("written", rows["vendor"].Status);
        Assert.Equal("Example Supplies", rows["vendor"].Value);
        Assert.Equal("1250.5", rows["amount"].Value);
        Assert.Equal("not_written", rows["category"].Status); // not one of the options
        Assert.Contains("not an option", rows["category"].Warning);
        Assert.DoesNotContain("[invalid_option]", rows["category"].Warning);
        Assert.Equal("calculated", rows["total"].Status);
        Assert.Equal("no_value", rows["note"].Status);
        Assert.Equal("no_value", rows["missing"].Status);
        Assert.Equal("unknown_control", rows["x"].Status);
    }

    [Fact]
    public void Preview_shows_table_rows_with_column_labels()
    {
        var node = Node(new AgentMappingEntry
        {
            Path = "items", Kind = "table", ControlJsonId = "c_items",
            Columns = [new() { Path = "name", ColumnJsonId = "k_name" }, new() { Path = "qty", ColumnJsonId = "k_qty" }],
        });
        var p = AgentMappingEditor.Preview(node, Json("""{"items":[{"name":"Desk","qty":2},{"name":"Chair","qty":4}]}"""), Form());
        var row = Assert.Single(p.Rows);
        Assert.Equal("table", row.Kind);
        Assert.Equal("2 row(s)", row.Value);
        Assert.Equal(["Item", "Qty", "Product", "Subtotal"], row.Columns);
        Assert.Equal(["Desk", "2", "", ""], row.Rows![0]);
    }

    [Fact]
    public void Preview_protected_field_is_flagged_and_number_series_takes_no_number()
    {
        var node = Node(Field("vendor", "c_vendor")) with { };
        node = node with
        {
            Form = node.Form! with
            {
                ProtectedFields = ["c_vendor"],
                NumberSeries = new AgentNumberSeriesRef
                {
                    Name = "PR", ControlJsonId = "c_ref",
                    Derived = [new() { ControlJsonId = "c_notes", Suffix = "B", WhenPath = "split", WhenEquals = "yes" }],
                },
            },
        };
        var p = AgentMappingEditor.Preview(node, Json("""{"vendor":"A","split":"no"}"""), Form());

        Assert.Contains("Protected", p.Rows.First(r => r.Path == "vendor").Note);
        var series = p.Rows.First(r => r.Kind == "number_series");
        Assert.Contains("Not taken", series.Note);
        Assert.Equal("no_value", p.Rows.First(r => r.Kind == "derived_number").Status);

        var met = AgentMappingEditor.Preview(node, Json("""{"vendor":"A","split":"yes"}"""), Form());
        Assert.Equal("<series number>-B", met.Rows.First(r => r.Kind == "derived_number").Value);
    }

    [Fact]
    public async Task Preview_never_writes()
    {
        var store = new AgentOutputMapperTests.FakeStore { Controls = Form() };
        var editor = new AgentMappingEditor(store);
        await editor.PreviewAsync(new AgentMappingPreviewRequest { Settings = Node(Field("vendor", "c_vendor")), Output = Json("""{"vendor":"A"}""") });
        Assert.Empty(store.Writes);
    }

    // ---- validation additions ----

    private static JsonElement OutputSchema() => Json("""
        {"type":"object","properties":{
          "vendor":{"type":"string"},"amount":{"type":"string"},"needed":{"type":"number"},
          "category":{"type":"string","enum":["Hardware","Furniture"]},"notes":{"type":"object","properties":{}}}}
        """);

    [Fact]
    public void Validate_warns_on_type_mismatch_and_options_the_form_lacks()
    {
        var node = Node(Field("vendor", "c_vendor"), Field("amount", "c_amount"), Field("needed", "c_needed"), Field("category", "c_category"), Field("notes", "c_notes"));
        var issues = AgentMappingSuggest.Validate(node, Form(), OutputSchema());

        Assert.Contains(issues, i => i.Code == "type_mismatch" && i.Path == "form.mapping[1]" && i.Message.Contains("expects a number"));
        Assert.Contains(issues, i => i.Code == "type_mismatch" && i.Path == "form.mapping[2]" && i.Message.Contains("expects a date"));
        Assert.Contains(issues, i => i.Code == "type_mismatch" && i.Path == "form.mapping[4]");
        Assert.Contains(issues, i => i.Code == "option_not_on_form" && i.Message.Contains("Furniture"));
        Assert.DoesNotContain(issues, i => i.Path == "form.mapping[0]" && i.Code == "type_mismatch");
    }

    [Fact]
    public void Validate_keeps_unknown_calculated_duplicate_and_flags_unknown_protected_field()
    {
        var node = Node(Field("vendor", "c_vendor"), Field("vendor", "c_vendor"), Field("amount", "c_total"), Field("notes", "ghost"));
        node = node with { Form = node.Form! with { ProtectedFields = ["ghost_protected"] } };
        var issues = AgentMappingSuggest.Validate(node, Form(), OutputSchema());

        Assert.Contains(issues, i => i.Code == "duplicate_control");
        Assert.Contains(issues, i => i.Code == "calculated_control_skipped");
        Assert.Contains(issues, i => i.Code == "unknown_control" && i.Severity == "error");
        Assert.Contains(issues, i => i.Code == "unknown_protected_field");
    }
}
