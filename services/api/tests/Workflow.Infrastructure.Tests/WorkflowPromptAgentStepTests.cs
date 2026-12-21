using System.Text.Json;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The Prompt agent step: its block settings, routing by answer, the saved answer shape and the /chat body.</summary>
public sealed class WorkflowPromptAgentStepTests
{
    private const string WorkflowJson = """
        {"blocks":[
          {"id":"A1","type":"PROMPT_AGENT","settings":{"promptAgent":{"step":"classification",
            "routes":[{"when":"INVOICE, CREDIT_NOTE","to":"EXTRACT"},{"when":"*","to":"UNPROCESSED"}]}}},
          {"id":"B1","type":"FTP_AGENT","settings":{}}
        ]}
        """;

    [Fact]
    public void Reads_the_step_and_routes_of_the_block()
    {
        var settings = WorkflowPromptAgentJson.TryRead(WorkflowJson, "A1");

        Assert.NotNull(settings);
        Assert.Equal("classification", settings!.Step);
        Assert.Equal(2, settings.Routes.Count);
        Assert.Null(WorkflowPromptAgentJson.TryRead(WorkflowJson, "B1"));
    }

    [Theory]
    [InlineData("INVOICE", "EXTRACT")]
    [InlineData("credit_note", "EXTRACT")]
    [InlineData("STATEMENT", "UNPROCESSED")]
    [InlineData("", "UNPROCESSED")]
    public void Routes_by_the_answer_with_star_for_the_rest(string answer, string target)
    {
        var settings = WorkflowPromptAgentJson.TryRead(WorkflowJson, "A1")!;

        Assert.Equal(target, settings.TargetFor(answer));
    }

    [Fact]
    public void Classification_answer_is_saved_with_the_document_type()
    {
        using var doc = JsonDocument.Parse("""{"label":"invoice","reason":"Has a total due."}""");

        var (saved, outcome, comment) = WorkflowPromptAgentStepService.BuildAnswer("classification", "SUCCEEDED", null, doc.RootElement);

        Assert.Equal("SUCCEEDED", outcome);
        Assert.Equal("INVOICE", saved.GetProperty("classification").GetProperty("documentType").GetString());
        Assert.Contains("INVOICE", comment);
    }

    [Fact]
    public void Classification_of_another_document_type_routes_as_a_failure()
    {
        using var doc = JsonDocument.Parse("""{"label":"CREDIT_NOTE","reason":"Titled credit memo."}""");

        var (saved, outcome, comment) = WorkflowPromptAgentStepService.BuildAnswer("classification", "SUCCEEDED", null, doc.RootElement);

        Assert.Equal("FAILED", outcome);
        Assert.Equal("CREDIT_NOTE", saved.GetProperty("classification").GetProperty("documentType").GetString());
        Assert.Contains("CREDIT_NOTE", comment);
    }

    [Fact]
    public void Prompt_agent_form_mapping_is_read_from_the_block()
    {
        const string json = """{"blocks":[{"id":"A1","settings":{"promptAgent":{"step":"classification","routes":[{"when":"SUCCEEDED","to":"B"},{"when":"*","to":"C"}],"form":{"formId":"1","mapping":[{"path":"Classification Status","kind":"field","controlJsonId":"c1"}]}}}}]}""";

        var settings = WorkflowPromptAgentJson.TryRead(json, "A1")!;

        Assert.Equal("B", settings.TargetFor("SUCCEEDED"));
        Assert.Equal("C", settings.TargetFor("FAILED"));
        Assert.Equal("c1", Assert.Single(settings.Form!.Mapping).ControlJsonId);
    }

    [Fact]
    public void Ocr_to_json_answer_is_saved_as_an_extraction()
    {
        using var doc = JsonDocument.Parse("""{"invoice_header":{"invoice No":"1"},"line_items":[{"lineNo":"1"}]}""");

        var (saved, outcome, _) = WorkflowPromptAgentStepService.BuildAnswer("ocr_to_json", "SUCCEEDED", null, doc.RootElement);

        Assert.Equal("SUCCEEDED", outcome);
        Assert.Equal("SUCCEEDED", saved.GetProperty("Extraction Status").GetString());
        Assert.Equal("1", saved.GetProperty("extraction").GetProperty("invoiceHeader").GetProperty("invoice No").GetString());
        Assert.Equal(1, saved.GetProperty("extraction").GetProperty("lineItems").GetArrayLength());
    }

    [Fact]
    public void A_failed_call_routes_as_failed()
    {
        var (saved, outcome, comment) = WorkflowPromptAgentStepService.BuildAnswer("ocr_to_json", "FAILED", "no answer in time", null);

        Assert.Equal("FAILED", outcome);
        Assert.Equal("no answer in time", saved.GetProperty("ERROR CODE").GetString());
        Assert.Contains("no answer in time", comment);
    }

    [Fact]
    public void Chat_body_asks_the_prompt_intent_for_the_step()
    {
        var args = new WorkflowPromptAgentStepJobArgs(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "A1");

        using var doc = JsonDocument.Parse(WorkflowPromptAgentStepService.BuildChatBody(args, "ocr_to_json", "folder/file.pdf"));

        Assert.Equal("prompt", doc.RootElement.GetProperty("intent").GetString());
        var payload = doc.RootElement.GetProperty("payload");
        Assert.Equal("ocr_to_json", payload.GetProperty("prompt_step").GetString());
        Assert.Equal(args.WorkflowId.ToString("D"), payload.GetProperty("workflow_id").GetString());
        Assert.Equal("folder/file.pdf", payload.GetProperty("filepath").GetString());
    }
}
