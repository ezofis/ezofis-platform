using System.Text.Json.Nodes;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Services.ConnectedFormValuesMerger;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ConnectedFormValuesMergerTests
{
    [Fact]
    public void Adds_other_forms_values_and_keeps_the_rows_own()
    {
        var merged = Merge(
            """{"name":"Asha","vehicle":""}""",
            "form-a",
            [
                new ConnectedFormValues("form-a", """{"name":"ignored"}"""),
                new ConnectedFormValues("form-b", """{"name":"other","vehicle":"TN01","value":5}"""),
            ]);

        var json = JsonNode.Parse(merged!)!.AsObject();
        Assert.Equal("Asha", (string?)json["name"]);
        Assert.Equal("TN01", (string?)json["vehicle"]);
        Assert.Equal(5, (int?)json["value"]);
    }

    [Fact]
    public void First_filled_form_wins_and_empty_values_are_skipped()
    {
        var merged = Merge(
            null,
            "form-a",
            [
                new ConnectedFormValues("form-b", """{"x":"","y":[]}"""),
                new ConnectedFormValues("form-c", """{"x":"from c","y":["1"]}"""),
            ]);

        var json = JsonNode.Parse(merged!)!.AsObject();
        Assert.Equal("from c", (string?)json["x"]);
        Assert.Single(json["y"]!.AsArray());
    }

    [Fact]
    public void Returns_the_input_when_nothing_changes()
    {
        const string formData = """{"name":"Asha"}""";
        Assert.Same(formData, Merge(formData, "form-a", []));
        Assert.Same(formData, Merge(formData, "FORM-A", [new ConnectedFormValues("form-a", """{"z":"1"}""")]));
        Assert.Same(formData, Merge(formData, "form-a", [new ConnectedFormValues("form-b", "not json")]));
    }
}
