using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Agent Builder P2-C: the generic output mapper (ports the cases of FtlQuoteFormDataMergeTests to AgentFormText.MergeFormData).</summary>
public sealed class AgentOutputMapperTests
{
    private static readonly JsonSerializerOptions Json = new();

    internal static string Fixtures()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "contracts", "agent-builder", "fixtures")))
            dir = dir.Parent;
        Assert.NotNull(dir);
        return Path.Combine(dir!.FullName, "contracts", "agent-builder", "fixtures");
    }

    /// <summary>Form 787372d8 of the RFQ clone: controls as wFormControl would list them (ids ascending, columns after their table).</summary>
    internal static List<AgentFormControl> QualifierForm() =>
    [
        new(1, 0, "ctl_company", "Company Name", "SHORT_TEXT", null, "Company Name"),
        new(2, 0, "ctl_project", "Project", "SHORT_TEXT", null, "Project"),
        new(3, 0, "ctl_project_type", "Project type", "SINGLE_SELECT", null, "Project type", Options: ["modernization", "new_construction", "unknown"]),
        new(4, 0, "ctl_flags", "Flags", "LONG_TEXT", null, "Flags"),
        new(5, 0, "ctl_reasoning", "Reasoning", "LONG_TEXT", null, "Reasoning"),
        new(6, 0, "ctl_matched_items", "Matched Items", "DYNAMIC_TABLE", null, "Matched Items"),
        new(7, 6, "col_item", "Item", "SHORT_TEXT", null, "Item"),
        new(8, 6, "col_category", "Category", "SHORT_TEXT", null, "Category"),
        new(9, 6, "col_catalog_ref", "Catalog Ref", "SHORT_TEXT", null, "Catalog Ref"),
        new(10, 6, "col_note", "Note", "SHORT_TEXT", null, "Note"),
        new(11, 0, "ctl_excluded_items", "Excluded Items", "DYNAMIC_TABLE", null, "Excluded Items"),
        new(12, 11, "col_x_item", "Item", "SHORT_TEXT", null, "Item"),
        new(13, 11, "col_x_reason", "Reason", "SHORT_TEXT", null, "Reason"),
        new(14, 0, "ctl_total", "Total", "CALCULATED", null, "Total"),
    ];

    internal static AgentNodeSettings QualifyNode() =>
        JsonSerializer.Deserialize<AgentNodeSettings>(File.ReadAllText(Path.Combine(Fixtures(), "node-settings", "qualify.agent-node.json")), Json)!;

    private static JsonElement QualifyOutput()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures(), "envelopes", "ftl-qualify.qualify.json")));
        return doc.RootElement.GetProperty("output").Clone();
    }

    internal sealed class FakeStore : IAgentFormStore
    {
        public List<AgentFormControl> Controls { get; init; } = QualifierForm();
        public string? Existing { get; set; }
        public AgentFormTarget? Target { get; set; } = new("form-1", Guid.Parse("00000000-0000-4000-8000-0000000000aa"));
        public List<AgentFormWriteRequest> Writes { get; } = [];
        public Task<IReadOnlyList<AgentFormControl>> LoadControlsAsync(string formId, CancellationToken ct = default) => Task.FromResult<IReadOnlyList<AgentFormControl>>(Controls);
        public Task<string?> LoadExistingFormDataAsync(Guid w, Guid i, CancellationToken ct = default) => Task.FromResult(Existing);
        public Task<AgentFormTarget?> ResolveTargetAsync(Guid w, Guid i, string f, CancellationToken ct = default) => Task.FromResult(Target);
        public Task<int> WriteAsync(AgentFormWriteRequest r, CancellationToken ct = default) { Writes.Add(r); return Task.FromResult(r.FormData.Count); }
    }

    private static AgentMapRequest Request(AgentNodeSettings s, JsonElement output, bool rerun = false) =>
        new() { WorkflowId = Guid.NewGuid(), InstanceId = Guid.NewGuid(), ActivityId = "act_qualify", Settings = s, Output = output, RunId = "run-1", IsRerun = rerun };

    // ---- qualifier fixture -> jsonId map ----

    [Fact]
    public async Task Qualifier_fixture_lands_in_the_right_fields_and_tables()
    {
        var mapper = new AgentOutputMapper(new FakeStore());
        var r = await mapper.BuildAsync(Request(QualifyNode(), QualifyOutput()));

        Assert.Equal("modernization", r.FormDataFields["ctl_project_type"]);
        Assert.Equal("Example Tower Elevator Modernization", r.FormDataFields["ctl_project"]);
        Assert.Equal("Example Builders Ltd", r.FormDataFields["ctl_company"]);
        Assert.Equal("Roller guide size to be confirmed", r.FormDataFields["ctl_flags"]);
        Assert.StartsWith("This is a modernization", r.FormDataFields["ctl_reasoning"]);
        Assert.DoesNotContain("ctl_total", r.FormDataFields.Keys); // CALCULATED never written

        using var matched = JsonDocument.Parse(r.FormDataFields["ctl_matched_items"]);
        var rows = matched.RootElement.EnumerateArray().ToList();
        Assert.Equal(2, rows.Count);
        Assert.Equal(["col_item", "col_category", "col_catalog_ref", "col_note"], rows[0].EnumerateObject().Select(p => p.Name).ToArray());
        Assert.Equal("Governor, left hand (4 units)", rows[0].GetProperty("col_item").GetString());
        Assert.Equal("WG_TEST_GOVERNOR_LH", rows[0].GetProperty("col_catalog_ref").GetString());
        Assert.Equal("", rows[1].GetProperty("col_catalog_ref").GetString()); // null in the output -> empty cell

        using var excluded = JsonDocument.Parse(r.FormDataFields["ctl_excluded_items"]);
        Assert.Equal("Out of scope: finishes are not distributor equipment.", excluded.RootElement[0].GetProperty("col_x_reason").GetString());
        Assert.Empty(r.Warnings);
        Assert.Empty(r.SkippedProtected);
    }

    [Fact]
    public async Task Rerun_write_goes_through_the_store_and_reports_what_was_written()
    {
        var store = new FakeStore();
        var res = await new AgentOutputMapper(store).WriteAsync(Request(QualifyNode(), QualifyOutput(), rerun: true));

        var write = Assert.Single(store.Writes);
        Assert.Equal("form-1", write.FormId);
        Assert.Equal(2, write.Tables.Count);
        Assert.Contains("ctl_matched_items", res.Written);
        // ezfb JSON is keyed by column NAME, inbox JSON by jsonId.
        Assert.Contains("\"Item\"", write.Tables.First(t => t.ControlJsonId == "ctl_matched_items").EzfbJson);
        Assert.Contains("\"col_item\"", write.Tables.First(t => t.ControlJsonId == "ctl_matched_items").Json);
    }

    [Fact]
    public async Task Write_without_a_form_entry_writes_nothing_and_says_so()
    {
        var store = new FakeStore { Target = null };
        var res = await new AgentOutputMapper(store).WriteAsync(Request(QualifyNode(), QualifyOutput(), rerun: true));
        Assert.Empty(store.Writes);
        Assert.Empty(res.Written);
        Assert.Contains(res.Warnings, w => w.Path == "form");
    }

    // ---- protected fields ----

    [Fact]
    public async Task Rerun_keeps_a_protected_field_that_has_a_value_and_replaces_the_rest()
    {
        var store = new FakeStore { Existing = """{"ctl_company":"Edited By Hand","ctl_project":"","ctl_reasoning":"old reasoning"}""" };
        var r = await new AgentOutputMapper(store).BuildAsync(Request(QualifyNode(), QualifyOutput(), rerun: true));

        Assert.DoesNotContain("ctl_company", r.FormDataFields.Keys);          // protected + non-empty: kept
        Assert.Contains("ctl_company", r.SkippedProtected);
        Assert.Equal("Example Tower Elevator Modernization", r.FormDataFields["ctl_project"]); // protected but empty: written
        Assert.StartsWith("This is a modernization", r.FormDataFields["ctl_reasoning"]);        // not protected: agent-owned, replaced
    }

    [Fact]
    public async Task Protected_field_holding_only_a_default_zero_is_not_protected()
    {
        var settings = QualifyNode() with { Form = QualifyNode().Form! with { ProtectedFields = ["ctl_project"] } };
        var store = new FakeStore { Existing = """{"ctl_project":"0"}""" };
        var r = await new AgentOutputMapper(store).BuildAsync(Request(settings, QualifyOutput(), rerun: true));
        Assert.Equal("Example Tower Elevator Modernization", r.FormDataFields["ctl_project"]);
    }

    [Fact]
    public async Task Agent_owned_table_is_replaced_and_an_empty_result_empties_it_on_rerun()
    {
        using var doc = JsonDocument.Parse("""{"matched_items":[],"excluded_items":[]}""");
        var store = new FakeStore { Existing = """{"ctl_matched_items":"[{\"col_item\":\"old\"}]"}""" };
        var rerun = await new AgentOutputMapper(store).BuildAsync(Request(QualifyNode(), doc.RootElement, rerun: true));
        Assert.Equal("[]", rerun.FormDataFields["ctl_matched_items"]);

        var first = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode(), doc.RootElement));
        Assert.DoesNotContain("ctl_matched_items", first.FormDataFields.Keys);
    }

    // ---- single select ----

    [Fact]
    public async Task Invalid_select_option_is_never_written_and_becomes_a_warning()
    {
        using var doc = JsonDocument.Parse("""{"project_type":"skyscraper","project_name":"P"}""");
        var r = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode(), doc.RootElement));
        Assert.DoesNotContain("ctl_project_type", r.FormDataFields.Keys);
        var w = Assert.Single(r.Warnings);
        Assert.Equal("project_type", w.Path);
        Assert.Equal(AgentMapCodes.InvalidOption, AgentMapCodes.CodeOf(w));
        Assert.Contains("modernization", w.Message);
        Assert.Equal("P", r.FormDataFields["ctl_project"]);
    }

    [Theory]
    [InlineData("Modernization", "modernization")]
    [InlineData(" new_construction ", "new_construction")]
    public async Task Select_value_is_written_in_the_forms_own_spelling(string given, string expected)
    {
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(new { project_type = given }));
        var r = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode(), doc.RootElement));
        Assert.Equal(expected, r.FormDataFields["ctl_project_type"]);
    }

    // ---- types / calculated / unknown ----

    [Fact]
    public async Task Calculated_control_is_written_only_when_skipCalculated_is_false()
    {
        var form = QualifyNode().Form! with { Mapping = [new AgentMappingEntry { Path = "confidence", ControlJsonId = "ctl_total" }], SkipCalculated = true };
        using var doc = JsonDocument.Parse("""{"confidence":0.92}""");
        var skip = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode() with { Form = form }, doc.RootElement));
        Assert.Empty(skip.FormDataFields);
        var write = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode() with { Form = form with { SkipCalculated = false } }, doc.RootElement));
        Assert.Equal("0.92", write.FormDataFields["ctl_total"]);
    }

    [Fact]
    public async Task Unknown_control_and_table_kind_on_a_field_are_warnings_not_failures()
    {
        var form = QualifyNode().Form! with
        {
            Mapping =
            [
                new AgentMappingEntry { Path = "project_name", ControlJsonId = "ctl_missing" },
                new AgentMappingEntry { Path = "flags", Kind = "table", ControlJsonId = "ctl_flags" },
            ],
        };
        var r = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode() with { Form = form }, QualifyOutput()));
        Assert.Empty(r.FormDataFields);
        Assert.Equal([AgentMapCodes.UnknownControl, AgentMapCodes.TypeMismatch], r.Warnings.Select(w => AgentMapCodes.CodeOf(w)!).ToArray());
    }

    [Fact]
    public async Task Control_is_found_by_name_or_label_when_the_jsonId_does_not_match()
    {
        var form = QualifyNode().Form! with { Mapping = [new AgentMappingEntry { Path = "project_name", ControlJsonId = "Project" }] };
        var r = await new AgentOutputMapper(new FakeStore()).BuildAsync(Request(QualifyNode() with { Form = form }, QualifyOutput()));
        Assert.Equal("Example Tower Elevator Modernization", r.FormDataFields["ctl_project"]);
    }

    [Fact]
    public async Task Output_values_become_form_text()
    {
        var controls = new List<AgentFormControl>
        {
            new(1, 0, "a", "A", "SHORT_TEXT", null, null), new(2, 0, "b", "B", "SHORT_TEXT", null, null),
            new(3, 0, "c", "C", "SHORT_TEXT", null, null), new(4, 0, "d", "D", "SHORT_TEXT", null, null), new(5, 0, "e", "E", "SHORT_TEXT", null, null),
        };
        var form = new AgentNodeForm
        {
            FormId = "f",
            Mapping =
            [
                new() { Path = "n", ControlJsonId = "a" }, new() { Path = "t", ControlJsonId = "b" }, new() { Path = "list", ControlJsonId = "c" },
                new() { Path = "obj.deep[1]", ControlJsonId = "d" }, new() { Path = "nothing", ControlJsonId = "e" },
            ],
        };
        using var doc = JsonDocument.Parse("""{"n":12.50,"t":true,"list":["x","","y"],"obj":{"deep":["p","q"]},"nothing":null}""");
        var r = AgentMapperCore.Map(form, doc.RootElement, controls, new HashSet<string>(), false);
        Assert.Equal("12.50", r.FormData["a"]);
        Assert.Equal("true", r.FormData["b"]);
        Assert.Equal("x, y", r.FormData["c"]);
        Assert.Equal("q", r.FormData["d"]);
        Assert.DoesNotContain("e", r.FormData.Keys);
    }

    // ---- tables ----

    [Fact]
    public void Table_column_order_follows_the_form_not_the_mapping_or_the_row()
    {
        // Columns declared in reverse in the mapping, rows list properties in yet another order; control rows listed out of order too.
        var controls = QualifierForm().OrderByDescending(c => c.Id).ToList();
        var entry = new AgentMappingEntry
        {
            Path = "excluded_items", Kind = "table", ControlJsonId = "ctl_excluded_items",
            Columns = [new() { Path = "reason", ColumnJsonId = "col_x_reason" }, new() { Path = "item", ColumnJsonId = "col_x_item" }],
        };
        using var doc = JsonDocument.Parse("""{"excluded_items":[{"reason":"r1","item":"i1"}]}""");
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, controls, new HashSet<string>(), false);
        Assert.Equal("""[{"col_x_item":"i1","col_x_reason":"r1"}]""", r.FormData["ctl_excluded_items"]);
    }

    [Fact]
    public void Table_without_listed_columns_maps_row_properties_to_columns_by_name()
    {
        var entry = new AgentMappingEntry { Path = "excluded_items", Kind = "table", ControlJsonId = "ctl_excluded_items" };
        using var doc = JsonDocument.Parse("""{"excluded_items":[{"Item":"i1","REASON":"r1","extra":"ignored"}]}""");
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, QualifierForm(), new HashSet<string>(), false);
        Assert.Equal("""[{"col_x_item":"i1","col_x_reason":"r1"}]""", r.FormData["ctl_excluded_items"]);
    }

    [Fact]
    public void Unknown_table_column_is_a_warning_and_empty_rows_are_dropped()
    {
        var entry = new AgentMappingEntry
        {
            Path = "excluded_items", Kind = "table", ControlJsonId = "ctl_excluded_items",
            Columns = [new() { Path = "item", ColumnJsonId = "col_x_item" }, new() { Path = "reason", ColumnJsonId = "col_nope" }],
        };
        using var doc = JsonDocument.Parse("""{"excluded_items":[{"item":"i1","reason":"r"},{"item":"","reason":"only-unmapped"}]}""");
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, QualifierForm(), new HashSet<string>(), false);
        Assert.Equal("""[{"col_x_item":"i1","col_x_reason":""}]""", r.FormData["ctl_excluded_items"]);
        Assert.Equal(AgentMapCodes.UnknownColumn, AgentMapCodes.CodeOf(Assert.Single(r.Warnings)));
    }

    [Fact]
    public void Object_value_on_a_table_control_is_stored_whole_and_a_string_array_fills_the_first_column()
    {
        var entry = new AgentMappingEntry { Path = "obj", Kind = "table", ControlJsonId = "ctl_excluded_items" };
        using var doc = JsonDocument.Parse("""{"obj":{"Confirmed":["a"],"Unknown":[]}}""");
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, QualifierForm(), new HashSet<string>(), false);
        Assert.Equal("""{"Confirmed":["a"],"Unknown":[]}""", r.FormData["ctl_excluded_items"]);

        var entry2 = entry with { Path = "list" };
        using var doc2 = JsonDocument.Parse("""{"list":["one","two"]}""");
        var r2 = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry2] }, doc2.RootElement, QualifierForm(), new HashSet<string>(), false);
        Assert.Equal("""[{"col_x_item":"one","col_x_reason":""},{"col_x_item":"two","col_x_reason":""}]""", r2.FormData["ctl_excluded_items"]);
    }

    [Fact]
    public void A_table_called_line_items_also_fills_the_line_items_json_for_move_next()
    {
        var controls = new List<AgentFormControl>
        {
            new(1, 0, "li", "Line Items", "DYNAMIC_TABLE", null, null), new(2, 1, "li_p", "Product", "SHORT_TEXT", null, null), new(3, 1, "li_q", "Qty", "NUMBER", null, null),
        };
        var entry = new AgentMappingEntry { Path = "items", Kind = "table", ControlJsonId = "li" };
        using var doc = JsonDocument.Parse("""{"items":[{"product":"Widget","qty":3}]}""");
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, controls, new HashSet<string>(), false);
        Assert.Equal("""[{"li_p":"Widget","li_q":"3"}]""", r.LineItemsJson);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public void Property_table_mapping_keeps_every_non_empty_row_and_exactly_the_form_columns_in_order(int seed)
    {
        var rng = new Random(seed);
        var children = Enumerable.Range(0, 2 + rng.Next(5)).Select(i => new AgentFormControl(100 + i * 3 + rng.Next(3), 1, $"c{i}", $"Col {i}", "SHORT_TEXT", null, $"Col {i}")).ToList();
        var controls = new List<AgentFormControl> { new(1, 0, "t", "T", "TABLE", null, null) };
        controls.AddRange(children.OrderBy(_ => rng.Next())); // shuffled listing
        var expectedOrder = children.OrderBy(c => c.Id).Select(c => c.JsonId).ToList();

        var entry = new AgentMappingEntry
        {
            Path = "rows", Kind = "table", ControlJsonId = "t",
            Columns = children.OrderBy(_ => rng.Next()).Select(c => new AgentMappingColumn { Path = "p_" + c.JsonId, ColumnJsonId = c.JsonId }).ToList(),
        };
        var rowCount = rng.Next(0, 12);
        var expectedRows = 0;
        var rows = new List<Dictionary<string, object?>>();
        for (var i = 0; i < rowCount; i++)
        {
            var row = new Dictionary<string, object?>();
            var any = false;
            foreach (var c in children.OrderBy(_ => rng.Next()))
            {
                var v = rng.Next(3) == 0 ? null : rng.Next(2) == 0 ? "" : $"v{i}_{c.JsonId}";
                row["p_" + c.JsonId] = v;
                any |= !string.IsNullOrEmpty(v);
            }
            if (any) expectedRows++;
            rows.Add(row);
        }

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(new { rows }));
        var r = AgentMapperCore.Map(new AgentNodeForm { FormId = "f", Mapping = [entry] }, doc.RootElement, controls, new HashSet<string>(), false);
        if (expectedRows == 0)
        {
            Assert.DoesNotContain("t", r.FormData.Keys);
            return;
        }

        using var result = JsonDocument.Parse(r.FormData["t"]);
        Assert.Equal(expectedRows, result.RootElement.GetArrayLength());
        foreach (var row in result.RootElement.EnumerateArray())
            Assert.Equal(expectedOrder, row.EnumerateObject().Select(p => p.Name).ToList());
    }

    // ---- merge helper (ported from FtlQuoteFormDataMergeTests) ----

    private static string Merge(string existing, string key, string incoming) =>
        AgentFormText.MergeFormData(existing, new Dictionary<string, string> { [key] = incoming })[key];

    [Theory]
    [InlineData("""{"f":"0"}""")]
    [InlineData("""{"f":0}""")]
    [InlineData("""{"f":"0.00"}""")]
    public void Merge_DefaultZero_GivesWayToTheAgentValue(string existing) => Assert.Equal("375", Merge(existing, "f", "375"));

    [Fact] public void Merge_RealSavedValue_IsKept() => Assert.Equal("450", Merge("""{"f":"450"}""", "f", "375"));
    [Fact] public void Merge_EmptyAgentValue_DoesNotClearZero() => Assert.Equal("0", Merge("""{"f":"0"}""", "f", ""));
    [Fact] public void Merge_BlankSavedValue_TakesTheAgentValue() => Assert.Equal("375", Merge("""{"f":""}""", "f", "375"));

    [Fact]
    public void Merge_AgentOwnedKey_IsReplacedEvenWhenFilled() =>
        Assert.Equal("new", AgentFormText.MergeFormData("""{"f":"old"}""", new Dictionary<string, string> { ["f"] = "new" }, new HashSet<string> { "f" })["f"]);

    // ---- suggest / validate ----

    [Fact]
    public async Task Suggest_maps_the_qualifier_schema_to_the_form_by_normalised_name()
    {
        using var schema = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures(), "schemas", "ftl-qualify.output.schema.json")));
        var s = await new AgentOutputMapper(new FakeStore()).SuggestAsync("f", schema.RootElement);

        var byPath = s.Mapping.ToDictionary(m => m.Path);
        Assert.Equal("ctl_project_type", byPath["project_type"].ControlJsonId);   // "project_type" ~ "Project type"
        Assert.Equal("ctl_flags", byPath["flags"].ControlJsonId);
        Assert.Equal("ctl_reasoning", byPath["reasoning"].ControlJsonId);
        Assert.Equal("table", byPath["matched_items"].Kind);
        Assert.Equal("ctl_matched_items", byPath["matched_items"].ControlJsonId);
        Assert.Equal(["col_item", "col_category", "col_catalog_ref", "col_note"], byPath["matched_items"].Columns!.Select(c => c.ColumnJsonId).ToArray());
        Assert.Contains("decision", s.UnmappedOutputPaths);
        Assert.Contains(s.UnmappedControls, c => c.ControlJsonId == "ctl_company");  // "customer_name" is not "Company Name"
        Assert.DoesNotContain(s.UnmappedControls, c => c.ControlJsonId == "ctl_total"); // calculated is never offered
        Assert.Equal(s.Mapping.Count, s.Mapping.Select(m => m.ControlJsonId).Distinct().Count()); // a control is used once
    }

    [Fact]
    public async Task Validate_accepts_the_qualify_fixture_node_and_reports_the_unmapped_required_field()
    {
        using var schema = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures(), "schemas", "ftl-qualify.output.schema.json")));
        var store = new FakeStore();
        store.Controls[2] = store.Controls[2] with { Required = true };      // Project type required and mapped
        store.Controls.Add(new(20, 0, "ctl_deadline", "Deadline", "DATE", null, "Deadline", Required: true));
        var issues = await new AgentOutputMapper(store).ValidateAsync(QualifyNode(), schema.RootElement);

        var issue = Assert.Single(issues);
        Assert.Equal(("warning", AgentMappingSuggest.UnmappedRequiredField), (issue.Severity, issue.Code));
        Assert.Contains("Deadline", issue.Message);
    }

    [Fact]
    public async Task Validate_reports_unknown_controls_columns_output_paths_and_kind_mismatches()
    {
        using var schema = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures(), "schemas", "ftl-qualify.output.schema.json")));
        var form = QualifyNode().Form! with
        {
            Mapping =
            [
                new() { Path = "project_name", ControlJsonId = "ctl_missing" },
                new() { Path = "not_in_schema", ControlJsonId = "ctl_project" },
                new() { Path = "matched_items", Kind = "table", ControlJsonId = "ctl_matched_items", Columns = [new() { Path = "item", ColumnJsonId = "col_nope" }, new() { Path = "nope", ColumnJsonId = "col_item" }] },
                new() { Path = "flags", Kind = "table", ControlJsonId = "ctl_flags" },
                new() { Path = "reasoning", ControlJsonId = "ctl_total" },
                new() { Path = "excluded_items", ControlJsonId = "ctl_excluded_items" },
                new() { Path = "reasoning", ControlJsonId = "ctl_flags" },
            ],
        };
        var issues = await new AgentOutputMapper(new FakeStore()).ValidateAsync(QualifyNode() with { Form = form }, schema.RootElement);
        var codes = issues.Select(i => (i.Code, i.Path)).ToList();
        Assert.Contains((AgentMappingSuggest.UnknownControl, "form.mapping[0]"), codes);
        Assert.Contains((AgentMappingSuggest.UnknownOutputPath, "form.mapping[1]"), codes);
        Assert.Contains((AgentMappingSuggest.UnknownControl, "form.mapping[2].columns[0]"), codes);
        Assert.Contains((AgentMappingSuggest.UnknownOutputPath, "form.mapping[2].columns[1]"), codes);
        Assert.Contains((AgentMappingSuggest.TypeMismatch, "form.mapping[3]"), codes);
        Assert.Contains((AgentMappingSuggest.CalculatedControlSkipped, "form.mapping[4]"), codes);
        Assert.Contains((AgentMappingSuggest.TypeMismatch, "form.mapping[5]"), codes);
        Assert.Contains((AgentMappingSuggest.DuplicateControl, "form.mapping[6]"), codes);
        Assert.All(issues.Where(i => i.Code is AgentMappingSuggest.UnknownControl or AgentMappingSuggest.UnknownOutputPath or AgentMappingSuggest.TypeMismatch), i => Assert.Equal("error", i.Severity));
    }

    [Fact]
    public async Task Number_series_control_is_not_reported_as_unmapped_required()
    {
        var store = new FakeStore();
        store.Controls.Add(new(30, 0, "ctl_number", "Estimate Number", "SHORT_TEXT", null, null, Required: true));
        var node = QualifyNode() with { Form = QualifyNode().Form! with { NumberSeries = new AgentNumberSeriesRef { Name = "est", ControlJsonId = "ctl_number" } } };
        var issues = await new AgentOutputMapper(store).ValidateAsync(node, JsonDocument.Parse("{}").RootElement);
        Assert.DoesNotContain(issues, i => i.Code == AgentMappingSuggest.UnmappedRequiredField);
    }

    // ---- number series wiring ----

    private sealed class CountingSeries : IAgentNumberSeries
    {
        public int Calls;
        public Task<string> AllocateAsync(string seriesName, string runId, string field, string? variant = null, CancellationToken ct = default) =>
            Task.FromResult($"{seriesName}-{++Calls:000}");
    }

    [Fact]
    public async Task Number_series_fills_its_control_once_and_a_rerun_keeps_an_existing_number()
    {
        var store = new FakeStore();
        store.Controls.Add(new(30, 0, "ctl_number", "Estimate Number", "SHORT_TEXT", null, null));
        var node = QualifyNode() with { Form = QualifyNode().Form! with { NumberSeries = new AgentNumberSeriesRef { Name = "EST", ControlJsonId = "ctl_number" } } };
        var series = new CountingSeries();
        var mapper = new AgentOutputMapper(store, series);

        var first = await mapper.BuildAsync(Request(node, QualifyOutput()));
        Assert.Equal("EST-001", first.FormDataFields["ctl_number"]);

        store.Existing = """{"ctl_number":"EST-001"}""";
        var rerun = await mapper.BuildAsync(Request(node, QualifyOutput(), rerun: true));
        Assert.DoesNotContain("ctl_number", rerun.FormDataFields.Keys);
        Assert.Equal(1, series.Calls);
    }

    // ---- form JSON details ----

    [Fact]
    public void Form_json_details_read_choices_and_required()
    {
        using var doc = JsonDocument.Parse("""
            {"pages":[{"fields":[
              {"id":"f1","type":"SINGLE_SELECT","label":"Type","settings":{"general":{"visibility":"REQUIRED"},"specific":{"customOptions":"A, B ,C"}}},
              {"id":"f2","type":"SHORT_TEXT","label":"Name","settings":{"general":{"required":true}}},
              {"id":"f3","type":"DROPDOWN","label":"Pick","settings":{"specific":{"options":["X",{"label":"Y"}]}}}
            ]}]}
            """);
        var map = new Dictionary<string, AgentFormWriter.FormJsonDetail>(StringComparer.OrdinalIgnoreCase);
        AgentFormWriter.CollectDetails(doc.RootElement, map);
        Assert.True(map["f1"].Required);
        Assert.Equal(["A", "B", "C"], map["f1"].Options);
        Assert.True(map["f2"].Required);
        Assert.Null(map["f2"].Options);
        Assert.Equal(["X", "Y"], map["f3"].Options);
    }
}
