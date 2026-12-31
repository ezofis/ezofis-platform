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

    private const string OwnPromptJson = """
        {"blocks":[{"id":"A1","type":"PROMPT_AGENT","settings":{"promptAgent":{"prompt":"Read the supplier.","model":"gpt-5.4-mini",
          "format":{"kind":"json","fields":[{"name":"supplier","type":"text","required":true}]},"routes":[{"when":"*","to":"FIX"}]}}}]}
        """;

    [Fact]
    public void A_step_with_its_own_prompt_sends_the_prompt_and_its_format()
    {
        var settings = WorkflowPromptAgentJson.TryRead(OwnPromptJson, "A1")!;
        Assert.True(settings.HasOwnPrompt);
        Assert.Null(settings.Step);
        Assert.False(WorkflowPromptAgentJson.TryRead(WorkflowJson, "A1")!.HasOwnPrompt);

        var args = new WorkflowPromptAgentStepJobArgs(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "A1");
        using var body = JsonDocument.Parse(WorkflowPromptAgentStepService.BuildChatBody(args, WorkflowPromptAgentStepService.OwnPromptStep, null, settings));
        var payload = body.RootElement.GetProperty("payload");
        Assert.Equal("Read the supplier.", payload.GetProperty("prompt_text").GetString());
        Assert.Equal("gpt-5.4-mini", payload.GetProperty("model").GetString());
        Assert.Equal("supplier", payload.GetProperty("output_format").GetProperty("fields")[0].GetProperty("name").GetString());
    }

    [Fact]
    public void What_the_step_reads_comes_from_its_settings_and_is_sent_along()
    {
        var json = OwnPromptJson.Replace("\"routes\"", "\"reads\":{\"allFiles\":true,\"pages\":2,\"form\":true,\"fields\":[\"Amount\"],\"email\":true},\"routes\"");
        var settings = WorkflowPromptAgentJson.TryRead(json, "A1")!;
        Assert.True(settings.Reads is { AllFiles: true, Pages: 2, Form: true, Email: true });
        Assert.Equal(["Amount"], settings.Reads!.Fields!);
        Assert.Null(WorkflowPromptAgentJson.TryRead(OwnPromptJson, "A1")!.Reads);

        var args = new WorkflowPromptAgentStepJobArgs(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "A1");
        var input = new WorkflowPromptAgentStepService.TicketInput(
            [KeyValuePair.Create("Amount", "10")], new Dictionary<string, string> { ["subject"] = "Hello" });
        using var body = JsonDocument.Parse(WorkflowPromptAgentStepService.BuildChatBody(
            args, WorkflowPromptAgentStepService.OwnPromptStep, "a.pdf", settings, ["a.pdf", "b.pdf"], input));
        var payload = body.RootElement.GetProperty("payload");
        Assert.Equal(2, payload.GetProperty("filepaths").GetArrayLength());
        Assert.Equal(2, payload.GetProperty("pages").GetInt32());
        Assert.Equal("Amount", payload.GetProperty("form_fields")[0].GetProperty("label").GetString());
        Assert.Equal("Hello", payload.GetProperty("email").GetProperty("subject").GetString());
    }

    [Fact]
    public void The_original_email_is_read_only_when_there_is_no_other_file()
    {
        static WorkflowAttachmentRowDto Row(string name, int minute) => new(
            Guid.NewGuid(), Guid.NewGuid(), name, "folder/" + name, 1, null, new DateTime(2026, 1, 1, 0, minute, 0, DateTimeKind.Utc),
            Guid.NewGuid(), null, null, null, null, null);
        var rows = Enumerable.Range(1, 6).Select(i => Row($"{i}.pdf", i)).Append(Row("mail.eml", 30)).ToList();

        Assert.Equal(["folder/6.pdf"], WorkflowPromptAgentStepService.PickFiles(rows, all: false));
        Assert.Equal(5, WorkflowPromptAgentStepService.PickFiles(rows, all: true).Count);
        Assert.Equal(["folder/mail.eml"], WorkflowPromptAgentStepService.PickFiles([Row("mail.eml", 1)], all: false));
        Assert.Empty(WorkflowPromptAgentStepService.PickFiles([Row("mail.eml", 1)], all: true, hasEmailText: true));
    }

    [Fact]
    public void Own_answer_is_saved_as_the_result_and_success_does_not_look_at_the_values()
    {
        using var doc = JsonDocument.Parse("""{"decision":"REJECT","label":"credit note","line_items":[{"qty":1}]}""");

        var (saved, outcome, _) = WorkflowPromptAgentStepService.BuildOwnAnswer("SUCCEEDED", null, doc.RootElement, "{}");

        Assert.Equal("SUCCEEDED", outcome);
        Assert.Equal("REJECT", saved.GetProperty("result").GetProperty("decision").GetString());
        Assert.Equal("CREDIT NOTE", saved.GetProperty("classification").GetProperty("documentType").GetString());
        Assert.Equal(1, saved.GetProperty("extraction").GetProperty("lineItems").GetArrayLength());
    }

    [Fact]
    public void Own_text_answer_is_the_comment_and_a_failure_says_why()
    {
        var (saved, outcome, comment) = WorkflowPromptAgentStepService.BuildOwnAnswer("SUCCEEDED", null, null, "A short summary.");
        Assert.Equal(("SUCCEEDED", "Prompt agent: A short summary."), (outcome, comment));
        Assert.Equal("A short summary.", saved.GetProperty("text").GetString());

        using var doc = JsonDocument.Parse("""{"supplier":null,"total":5}""");
        (saved, outcome, comment) = WorkflowPromptAgentStepService.BuildOwnAnswer("FAILED", "Required but empty: supplier", doc.RootElement, null);
        Assert.Equal("FAILED", outcome);
        Assert.Equal(5, saved.GetProperty("result").GetProperty("total").GetInt32());
        Assert.Contains("supplier", comment);
    }

    [Theory]
    [InlineData(0, 1, false, true)]
    [InlineData(0, 1, true, false)]
    [InlineData(1, 1, false, false)]
    [InlineData(0, 2, false, false)]
    public void The_only_next_step_is_never_used_after_a_failed_run(int routes, int actions, bool failed, bool expected) =>
        Assert.Equal(expected, WorkflowPromptAgentStepService.MayUseOnlyAction(routes, actions, failed));

    [Theory]
    [InlineData(new[] { 503, 200 }, 2, 200)]
    [InlineData(new[] { 400 }, 1, 400)]
    [InlineData(new[] { 0, 500, 502 }, 3, 502)]
    public async Task A_server_error_is_tried_again_and_a_refusal_is_not(int[] answers, int calls, int last)
    {
        var handler = new ScriptedHandler(answers);
        using var client = new HttpClient(handler);

        using var response = await WorkflowPromptAgentStepService.PostWithRetryAsync(
            client, "https://agents.example.com/chat", "{}", new NoWaitTime(), CancellationToken.None);

        Assert.Equal(calls, handler.Calls);
        Assert.Equal(last, (int)response.StatusCode);
    }

    /// <summary>Answers with the given status codes in order; 0 is "cannot be reached".</summary>
    private sealed class ScriptedHandler(int[] answers) : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var status = answers[Calls++];
            return status == 0
                ? throw new HttpRequestException("no connection")
                : Task.FromResult(new HttpResponseMessage((System.Net.HttpStatusCode)status));
        }
    }

    private sealed class NoWaitTime : TimeProvider
    {
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period) =>
            base.CreateTimer(callback, state, TimeSpan.Zero, period);
    }
}
