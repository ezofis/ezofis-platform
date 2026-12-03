using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The form note: which form answers reach the agent as Form.md, and how they read.</summary>
public sealed class AgentFormNoteTests
{
    private static AgentFormControl Control(int id, string jsonId, string label, string type = "SHORT_TEXT", int parentId = 0) =>
        new(id, parentId, jsonId, label, type, null, null);

    private static readonly HashSet<string> NoAgentFields = new(StringComparer.OrdinalIgnoreCase);

    [Fact]
    public void Answers_keep_typed_values_in_form_order_and_skip_empty_zero_and_non_answer_controls()
    {
        var controls = new List<AgentFormControl>
        {
            Control(3, "c_contractor", "Elevator contractor"),
            Control(1, "c_site", "Project / site"),
            Control(2, "c_empty", "Notes"),
            Control(4, "c_zero", "Openings", "NUMBER"),
            Control(5, "c_file", "Survey photos", "FILE_UPLOAD"),
            Control(6, "c_calc", "Total", "CALCULATED"),
            Control(7, "c_table", "Doors", "TABLE"),
            Control(8, "c_col", "Width", "NUMBER", parentId: 7),
            Control(9, "c_missing", "Not in the entry"),
        };
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["c_site"] = " Project A ",
            ["c_contractor"] = "FTL",
            ["c_empty"] = "  ",
            ["c_zero"] = "0",
            ["c_file"] = "[{\"id\":\"x\"}]",
            ["c_calc"] = "12",
            ["c_table"] = "[{\"c_col\":\"900\"}]",
            ["c_col"] = "900",
        };

        var answers = AgentFormNote.Answers(controls, values, NoAgentFields);

        Assert.Equal(new[] { "Project / site", "Elevator contractor" }, answers.Select(a => a.Label));
        Assert.Equal("Project A", answers[0].Value);
    }

    [Fact]
    public void Answers_leave_out_every_control_an_agent_step_writes()
    {
        var nodes = new[]
        {
            new AgentNodeSettings
            {
                Form = new AgentNodeForm
                {
                    Mapping = [new AgentMappingEntry { Path = "customer", ControlJsonId = "c_company" }],
                    NumberSeries = new AgentNumberSeriesRef { ControlJsonId = "c_quote_no", Derived = [new AgentDerivedNumber { ControlJsonId = "c_quote_no_2" }] },
                },
            },
            new AgentNodeSettings(), // a node without a form mapping
        };
        var written = AgentFormNote.AgentWrittenControls(nodes);
        Assert.Equal(new[] { "c_company", "c_quote_no", "c_quote_no_2" }, written.OrderBy(x => x));

        var controls = new List<AgentFormControl> { Control(1, "c_site", "Project / site"), Control(2, "C_COMPANY", "Company Name"), Control(3, "c_quote_no", "Quote No") };
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["c_site"] = "Project A", ["c_company"] = "ACME", ["c_quote_no"] = "EST-0007" };
        var answers = AgentFormNote.Answers(controls, values, written);
        Assert.Equal("Project / site", Assert.Single(answers).Label);
    }

    [Fact]
    public void A_multi_select_value_is_written_as_a_plain_list()
    {
        var controls = new List<AgentFormControl> { Control(1, "c_lines", "Product lines", "MULTI_SELECT"), Control(2, "c_text", "Remark") };
        var values = new Dictionary<string, string> { ["c_lines"] = "[\"Door Operators\",\"Governors\"]", ["c_text"] = "[see drawing" };
        var answers = AgentFormNote.Answers(controls, values, NoAgentFields);
        Assert.Equal("Door Operators, Governors", answers[0].Value);
        Assert.Equal("[see drawing", answers[1].Value);
    }

    [Fact]
    public void Build_writes_one_markdown_line_per_answer_and_keeps_multi_line_answers_in_their_item()
    {
        var text = AgentFormNote.Build([new AgentFormAnswer("Project / site", "Project A"), new AgentFormAnswer("Notes", "line 1\r\nline 2")]);
        Assert.StartsWith("# Form answers", text);
        Assert.Contains("- **Project / site**: Project A", text);
        Assert.Contains("- **Notes**: line 1\n  line 2", text);
    }

    [Theory]
    [InlineData("rfq.eml", true)]
    [InlineData("RFQ.EML ", true)]
    [InlineData("rfq.eml.pdf", false)]
    [InlineData("spec.pdf", false)]
    public void HasEmail_looks_for_an_eml_attachment(string name, bool expected) =>
        Assert.Equal(expected, AgentFormNote.HasEmail([new AgentInputFile(Guid.NewGuid(), name, "p/" + name, 1, null, DateTime.UtcNow)]));

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("off", false)]
    [InlineData("auto", false)]
    [InlineData(" On ", true)]
    public void Form_note_is_off_unless_explicitly_on(string? mode, bool on) =>
        Assert.Equal(on, AgentFormNoteModes.IsOn(mode));
}
