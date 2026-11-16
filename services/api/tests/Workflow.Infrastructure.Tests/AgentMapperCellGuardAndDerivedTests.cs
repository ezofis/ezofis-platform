using System.Text.Json;
using System.Text.Json.Serialization;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Single-select guard for table cells, and derived numbers (Quote 2/3 style) of the number series.</summary>
public sealed class AgentMapperCellGuardAndDerivedTests
{
    private const string Table = "t_lines", Product = "c_product", Qty = "c_qty", N1 = "n_1", N2 = "n_2", N3 = "n_3";

    private static List<AgentFormControl> Form() =>
    [
        new(1, 0, Table, "Line Item", "DYNAMIC_TABLE", null, null),
        new(2, 1, Product, "Product", "SINGLE_SELECT", null, "Product", Options: ["EL-100", "EL-200", "Door Operator (SKU-7)"]),
        new(3, 1, Qty, "Qty", "NUMBER", null, "Qty"),
        new(4, 0, N1, "Order Number", "SHORT_TEXT", null, null),
        new(5, 0, N2, "quote_2 Order Number", "SHORT_TEXT", null, null),
        new(6, 0, N3, "quote_3 Order Number", "SHORT_TEXT", null, null),
    ];

    private sealed class Store(string? existing = null) : IAgentFormStore
    {
        public Task<IReadOnlyList<AgentFormControl>> LoadControlsAsync(string f, CancellationToken c = default) => Task.FromResult<IReadOnlyList<AgentFormControl>>(Form());
        public Task<string?> LoadExistingFormDataAsync(Guid w, Guid i, CancellationToken c = default) => Task.FromResult(existing);
        public Task<AgentFormTarget?> ResolveTargetAsync(Guid w, Guid i, string f, CancellationToken c = default) => Task.FromResult<AgentFormTarget?>(null);
        public Task<int> WriteAsync(AgentFormWriteRequest r, CancellationToken c = default) => Task.FromResult(0);
    }

    private sealed class Series : IAgentNumberSeries
    {
        public int Calls;
        public Task<string> AllocateAsync(string name, string run, string field, string? variant = null, CancellationToken ct = default)
        {
            Calls++;
            return Task.FromResult("EST-0007");
        }
    }

    private static AgentNodeSettings Node(AgentNumberSeriesRef? series = null) => new()
    {
        AgentSlug = "ftl-quote",
        Form = new AgentNodeForm
        {
            FormId = "f",
            Mapping =
            [
                new AgentMappingEntry
                {
                    Path = "quotes[0].lines", Kind = "table", ControlJsonId = Table,
                    Columns = [new() { Path = "code", ColumnJsonId = Product }, new() { Path = "qty", ColumnJsonId = Qty }],
                },
            ],
            NumberSeries = series,
        },
    };

    private static AgentNumberSeriesRef Est() => new()
    {
        Name = "EST", ControlJsonId = N1,
        Derived =
        [
            new() { ControlJsonId = N2, Suffix = "Q2", WhenPath = "quotes[1].status", WhenEquals = "generated" },
            new() { ControlJsonId = N3, Suffix = "Q3", WhenPath = "quotes[2].status", WhenEquals = "generated" },
        ],
    };

    private static AgentMapRequest Req(AgentNodeSettings s, string outputJson, bool rerun = false)
    {
        using var doc = JsonDocument.Parse(outputJson);
        return new AgentMapRequest { WorkflowId = Guid.NewGuid(), InstanceId = Guid.NewGuid(), ActivityId = "a", Settings = s, Output = doc.RootElement.Clone(), RunId = "run-1", IsRerun = rerun };
    }

    private static string Quotes(string s2, string s3) =>
        $$"""{"quotes":[{"status":"generated","lines":[{"code":"EL-100","qty":1}]},{"status":"{{s2}}","lines":[]},{"status":"{{s3}}","lines":[]}]}""";

    // ---- table cell guard ----

    [Fact]
    public async Task Unknown_product_in_a_table_row_is_left_empty_and_warned_with_row_column_and_value()
    {
        var output = """{"quotes":[{"lines":[{"code":"EL-100","qty":2},{"code":"NOPE-9","qty":3},{"code":"el-200","qty":1}]}]}""";
        var r = await new AgentOutputMapper(new Store()).BuildAsync(Req(Node(), output));

        using var rows = JsonDocument.Parse(r.FormDataFields[Table]);
        var cells = rows.RootElement.EnumerateArray().Select(x => (x.GetProperty(Product).GetString(), x.GetProperty(Qty).GetString())).ToList();
        Assert.Equal([("EL-100", "2"), ("", "3"), ("EL-200", "1")], cells);   // other cells of the row stay; case fixed to the option

        var w = Assert.Single(r.Warnings);
        Assert.Equal(AgentMapCodes.InvalidOption, AgentMapCodes.CodeOf(w));
        Assert.Equal("quotes[0].lines[1].code", w.Path);
        Assert.Contains("Row 2", w.Message);
        Assert.Contains("'Product'", w.Message);
        Assert.Contains("'NOPE-9'", w.Message);
    }

    [Fact]
    public async Task Option_text_that_carries_code_description_or_sku_matches_only_as_the_whole_option()
    {
        // The guard compares with the option as the form lists it (same rule as top-level fields).
        var output = """{"quotes":[{"lines":[{"code":"Door Operator (SKU-7)","qty":1},{"code":"SKU-7","qty":1}]}]}""";
        var r = await new AgentOutputMapper(new Store()).BuildAsync(Req(Node(), output));
        using var rows = JsonDocument.Parse(r.FormDataFields[Table]);
        Assert.Equal(["Door Operator (SKU-7)", ""], rows.RootElement.EnumerateArray().Select(x => x.GetProperty(Product).GetString()).ToArray());
        Assert.Single(r.Warnings);
    }

    [Fact]
    public async Task A_row_whose_only_value_was_refused_is_dropped_and_the_ezfb_json_never_carries_the_value()
    {
        var output = """{"quotes":[{"lines":[{"code":"NOPE-9"},{"code":"EL-100","qty":1}]}]}""";
        var mapped = AgentMapperCore.Map(Node().Form!, Req(Node(), output).Output, Form(), new HashSet<string>(), false);
        Assert.DoesNotContain("NOPE-9", mapped.FormData[Table]);
        Assert.DoesNotContain("NOPE-9", mapped.Tables.Single().EzfbJson);
        using var rows = JsonDocument.Parse(mapped.FormData[Table]);
        Assert.Equal(1, rows.RootElement.GetArrayLength());
        Assert.Single(mapped.Warnings);
    }

    [Fact]
    public void Column_without_listed_options_accepts_any_value_and_many_options_are_abbreviated_in_the_warning()
    {
        var controls = Form();
        controls[1] = controls[1] with { Options = null };
        var output = Req(Node(), """{"quotes":[{"lines":[{"code":"ANYTHING","qty":1}]}]}""").Output;
        var open = AgentMapperCore.Map(Node().Form!, output, controls, new HashSet<string>(), false);
        Assert.Empty(open.Warnings);

        controls[1] = controls[1] with { Options = Enumerable.Range(1, 40).Select(i => $"P{i}").ToList() };
        var closed = AgentMapperCore.Map(Node().Form!, output, controls, new HashSet<string>(), false);
        var msg = Assert.Single(closed.Warnings).Message;
        Assert.Contains("(40 options)", msg);
        Assert.DoesNotContain("P40,", msg);
    }

    // ---- derived numbers ----

    [Theory]
    [InlineData("generated", "generated", "EST-0007-Q2", "EST-0007-Q3")]
    [InlineData("generated", "no_valid_option", "EST-0007-Q2", null)]
    [InlineData("no_valid_option", "generated", null, "EST-0007-Q3")]
    [InlineData("no_valid_option", "no_valid_option", null, null)]
    [InlineData("alternate_manual", "no_valid_option", null, null)]
    public async Task Derived_numbers_are_written_only_for_generated_variants(string s2, string s3, string? q2, string? q3)
    {
        var series = new Series();
        var r = await new AgentOutputMapper(new Store(), series).BuildAsync(Req(Node(Est()), Quotes(s2, s3)));
        Assert.Equal("EST-0007", r.FormDataFields[N1]);
        Assert.Equal(q2, r.FormDataFields.GetValueOrDefault(N2));
        Assert.Equal(q3, r.FormDataFields.GetValueOrDefault(N3));
        Assert.Equal(1, series.Calls);
    }

    [Fact]
    public async Task Rerun_does_not_burn_a_number_and_derives_from_the_number_on_the_ticket()
    {
        var series = new Series();
        var existing = """{"n_1":"EST-0003"}""";
        var r = await new AgentOutputMapper(new Store(existing), series).BuildAsync(Req(Node(Est()), Quotes("generated", "generated"), rerun: true));
        Assert.Equal(0, series.Calls);
        Assert.DoesNotContain(N1, r.FormDataFields.Keys);           // the issued number is not rewritten
        Assert.Equal("EST-0003-Q2", r.FormDataFields[N2]);          // derived ones follow the ticket's number, not a new one
        Assert.Equal("EST-0003-Q3", r.FormDataFields[N3]);
    }

    [Fact]
    public async Task Rerun_where_a_variant_became_generated_adds_its_number_and_one_that_stopped_is_left_as_it_was()
    {
        var existing = """{"n_1":"EST-0003","n_2":"EST-0003-Q2"}""";
        var r = await new AgentOutputMapper(new Store(existing), new Series()).BuildAsync(Req(Node(Est()), Quotes("no_valid_option", "generated"), rerun: true));
        Assert.DoesNotContain(N2, r.FormDataFields.Keys);          // not touched (an empty value would be skipped by the writer anyway)
        Assert.Equal("EST-0003-Q3", r.FormDataFields[N3]);
    }

    [Fact]
    public async Task Derived_number_wins_over_a_value_the_agent_mapped_to_the_same_control_and_protected_ones_stay()
    {
        var node = Node(Est());
        node = node with { Form = node.Form! with { Mapping = [.. node.Form!.Mapping, new AgentMappingEntry { Path = "quotes[1].order_number", ControlJsonId = N2 }] } };
        var output = """{"quotes":[{"status":"generated","lines":[]},{"status":"generated","order_number":"AGENT-GUESS","lines":[]},{"status":"no_valid_option","lines":[]}]}""";
        var r = await new AgentOutputMapper(new Store(), new Series()).BuildAsync(Req(node, output));
        Assert.Equal("EST-0007-Q2", r.FormDataFields[N2]);

        var guarded = node with { Form = node.Form! with { ProtectedFields = [N2] } };
        var kept = await new AgentOutputMapper(new Store("""{"n_2":"HAND-EDITED"}"""), new Series()).BuildAsync(Req(guarded, output, rerun: true));
        Assert.DoesNotContain(N2, kept.FormDataFields.Keys);
    }

    [Fact]
    public async Task Derived_without_a_series_service_still_derives_from_the_number_on_the_ticket_and_a_missing_control_warns()
    {
        var est = Est() with { Derived = [new() { ControlJsonId = N2, Suffix = "Q2", WhenPath = "quotes[1].status" }, new() { ControlJsonId = "nope", Suffix = "Q9", WhenPath = "quotes[1].status" }] };
        var r = await new AgentOutputMapper(new Store("""{"n_1":"EST-0001"}""")).BuildAsync(Req(Node(est), Quotes("generated", "generated"), rerun: true));
        Assert.Equal("EST-0001-Q2", r.FormDataFields[N2]);              // no whenEquals: any non-empty value counts
        Assert.Equal(AgentMapCodes.UnknownControl, AgentMapCodes.CodeOf(Assert.Single(r.Warnings)));
    }

    [Fact]
    public async Task Validate_checks_derived_controls_and_conditions_against_the_form_and_the_output_schema()
    {
        var schema = JsonDocument.Parse("""{"type":"object","properties":{"quotes":{"type":"array","items":{"type":"object","properties":{"status":{"type":"string"}}}}}}""").RootElement;
        var est = Est() with { Derived = [new() { ControlJsonId = N2, Suffix = "Q2", WhenPath = "quotes[1].status" }, new() { ControlJsonId = "nope", Suffix = "Q3", WhenPath = "quotes[2].nope" }] };
        var issues = await new AgentOutputMapper(new Store()).ValidateAsync(Node(est), schema);
        Assert.Contains(issues, i => i.Code == AgentMappingSuggest.UnknownControl && i.Path == "form.numberSeries.derived[1]");
        Assert.Contains(issues, i => i.Code == AgentMappingSuggest.UnknownOutputPath && i.Path == "form.numberSeries.derived[1]");
        Assert.DoesNotContain(issues, i => i.Path == "form.numberSeries.derived[0]");
    }

    // ---- contract fixture ----

    [Fact]
    public void Quote_node_fixture_deserializes_with_its_derived_numbers()
    {
        var options = new JsonSerializerOptions { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow };
        var node = JsonSerializer.Deserialize<AgentNodeSettings>(File.ReadAllText(Path.Combine(AgentOutputMapperTests.Fixtures(), "node-settings", "quote.agent-node.json")), options)!;
        var derived = node.Form!.NumberSeries!.Derived!;
        Assert.Equal(["Q2", "Q3"], derived.Select(d => d.Suffix).ToArray());
        Assert.All(derived, d => Assert.Equal("generated", d.WhenEquals));
        Assert.Equal(["quotes[1].status", "quotes[2].status"], derived.Select(d => d.WhenPath).ToArray());
    }
}
