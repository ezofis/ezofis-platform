using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep;
using SaaSApp.Workflow.Domain.Entities;
using SaaSApp.Workflow.Domain.Enums;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using WorkflowEntity = SaaSApp.Workflow.Domain.Entities.Workflow;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>The Classification step: settings, routes, the saved answer, and what happens when Decide cannot answer.</summary>
public sealed class WorkflowClassificationStepTests
{
    private const string Routes = """[{"when":"invoice","to":"ACC"},{"when":"custom:lease","to":"LEGAL"},{"when":"other","to":"ADMIN"},{"when":"unsure","to":"PERSON"}]""";
    private const string Categories = """[{"id":"invoice","label":"Invoice"},{"id":"custom:lease","label":"Lease","threshold":0.6}]""";

    private static string Json(string classification) =>
        """{"blocks":[{"id":"C1","type":"DOCUMENT_CLASSIFICATION","settings":{"classification":""" + classification + "}}]}";

    private static string Settings(string extra = "") => "{\"categories\":" + Categories + ",\"routes\":" + Routes + extra + "}";

    [Theory]
    [InlineData("invoice", "ACC")]
    [InlineData("custom:lease", "LEGAL")]
    [InlineData("other", "ADMIN")]
    [InlineData("unsure", "PERSON")]
    [InlineData("receipt", null)]
    public void Each_answer_has_its_own_route(string answer, string? target)
    {
        Assert.Equal(target, WorkflowClassificationJson.TryRead(Json(Settings()), "c1")!.TargetFor(answer));
    }

    [Fact]
    public void Settings_that_are_not_there_or_not_json_are_null()
    {
        Assert.Null(WorkflowClassificationJson.TryRead(Json(Settings()), "X"));
        Assert.Null(WorkflowClassificationJson.TryRead("not json", "C1"));
        Assert.Null(WorkflowClassificationJson.TryRead("""{"blocks":[{"id":"C1","settings":{}}]}""", "C1"));
    }

    [Theory]
    [InlineData("matched", "invoice", "Invoice", "INVOICE", "invoice", "SUCCEEDED")]
    [InlineData("matched", "custom:lease", "Lease", "LEASE", "custom:lease", "SUCCEEDED")]
    [InlineData("other", null, null, "OTHER", "other", "SUCCEEDED")]
    [InlineData("unsure", null, null, "UNSURE", "unsure", "FAILED")]
    public void The_answer_is_saved_in_the_shape_the_FTP_step_reads(
        string outcome, string? id, string? label, string documentType, string answer, string status)
    {
        var (saved, route, _) = WorkflowClassificationStepService.BuildAnswer(new DocumentClassification(outcome, id, label, "tie", null));

        Assert.Equal(answer, route);
        Assert.Equal(documentType, saved.GetProperty("classification").GetProperty("documentType").GetString());
        Assert.Equal(status, saved.GetProperty("Classification Status").GetString());
    }

    [Fact]
    public async Task A_matched_category_moves_the_ticket_along_its_route()
    {
        var run = new Run(Settings());
        run.Env.Files.Add(File("mail.eml", 0));
        run.Env.Files.Add(File("scan.pdf", -5));

        await run.ExecuteAsync();

        Assert.Equal("ACC", Assert.Single(run.Env.Moves).TargetActivityId);
        Assert.Equal("folder/scan.pdf", Assert.Single(run.Classifier.Files)); // the email itself is not the document
    }

    [Fact]
    public async Task When_decide_is_off_the_ticket_goes_to_unsure()
    {
        var run = new Run(Settings());
        run.Env.Files.Add(File("scan.pdf", 0));
        run.Classifier.Answer = () => throw new DocumentClassifierUnavailableException("EZOFIS Decide is not available", canRetry: false);

        await run.ExecuteAsync();

        var move = Assert.Single(run.Env.Moves);
        Assert.Equal("PERSON", move.TargetActivityId);
        Assert.Contains("not available", move.Comments);
        Assert.Single(run.Classifier.Files); // switched off: no point in retrying
    }

    [Fact]
    public async Task A_ticket_with_nothing_to_read_goes_to_unsure_without_asking()
    {
        var run = new Run(Settings());
        await run.ExecuteAsync();

        Assert.Equal("PERSON", Assert.Single(run.Env.Moves).TargetActivityId);
        Assert.Empty(run.Classifier.Files);
    }

    [Fact]
    public async Task A_result_without_a_route_keeps_the_ticket_and_says_why()
    {
        var run = new Run("{\"categories\":" + Categories + ",\"routes\":[{\"when\":\"other\",\"to\":\"ADMIN\"}]}");
        run.Env.Files.Add(File("scan.pdf", 0));

        await Assert.ThrowsAsync<InvalidOperationException>(run.ExecuteAsync);

        Assert.Empty(run.Env.Moves);
        Assert.Contains("no route is set", Assert.Single(run.Env.Comments).Text);
    }

    [Fact]
    public async Task A_late_duplicate_job_does_nothing()
    {
        var run = new Run(Settings());
        run.Env.OnActivity = false;
        await run.ExecuteAsync();
        Assert.Empty(run.Env.Moves);
    }

    [Fact]
    public void Only_the_chosen_form_fields_are_read()
    {
        AgentFormAnswer[] answers = [new("Type", "Refund"), new("Notes", "Hello")];
        Assert.Equal(["Type"], WorkflowClassificationStepService.ChosenFields(answers, ["type "]).Select(f => f.Key));
        Assert.Equal(2, WorkflowClassificationStepService.ChosenFields(answers, null).Count);
    }

    [Fact]
    public async Task The_client_sends_the_contract_body_with_key_and_tenant_and_reads_the_answer()
    {
        var http = new FakeHttp(HttpStatusCode.OK, """{"outcome":"matched","category":{"id":"invoice","label":"Invoice"},"reason":"matched","scores":{"invoice":0.9}}""");
        var tenant = Guid.NewGuid();

        var result = await Client(http).ClassifyAsync(tenant, [new("invoice", "Invoice")], "folder/a.pdf", [KeyValuePair.Create("Type", "Refund")]);

        Assert.Equal(("matched", "invoice"), (result.Outcome, result.CategoryId));
        Assert.Equal("http://agents.test/internal/decide/classify", http.Request!.RequestUri!.ToString());
        Assert.Equal(tenant.ToString("D"), http.Request.Headers.GetValues("X-Tenant-Id").Single());
        Assert.Equal("test-key", http.Request.Headers.GetValues("X-Gateway-Key").Single());
        var body = JsonNode.Parse(http.Body!)!;
        Assert.Equal("folder/a.pdf", (string?)body["file_path"]);
        Assert.Equal("Refund", (string?)body["form_fields"]![0]!["value"]);
    }

    [Theory]
    [InlineData(HttpStatusCode.ServiceUnavailable, false)]
    [InlineData(HttpStatusCode.BadGateway, true)]
    public async Task The_client_says_whether_a_retry_can_help(HttpStatusCode status, bool canRetry)
    {
        var ex = await Assert.ThrowsAsync<DocumentClassifierUnavailableException>(() =>
            Client(new FakeHttp(status, """{"error":"decide_x"}""")).ClassifyAsync(Guid.NewGuid(), [new("invoice", "Invoice")], "a.pdf", []));
        Assert.Equal(canRetry, ex.CanRetry);
    }

    private static AgentInputFile File(string name, int minutes) =>
        new(Guid.NewGuid(), name, "folder/" + name, 10, null, DateTime.UtcNow.AddMinutes(minutes));

    private static DocumentClassifier Client(FakeHttp http) => new(
        http, Microsoft.Extensions.Options.Options.Create(new AgentRunClientOptions { BaseUrl = "http://agents.test", GatewayKey = "test-key" }),
        Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions()), NullLogger<DocumentClassifier>.Instance);

    /// <summary>One run of the step service with fakes around it.</summary>
    private sealed class Run
    {
        private readonly WorkflowEntity _workflow = WorkflowEntity.Create(Guid.NewGuid(), "Test", null, TriggerType.Manual, Guid.NewGuid());
        private readonly WorkflowClassificationStepService _service;

        public Run(string settings)
        {
            var actions = JsonSerializer.Serialize(new[] { "ACC", "LEGAL", "ADMIN", "PERSON" }
                .Select(to => new WorkflowStepActionDto(to, "Go to " + to, to)));
            _workflow.AddStep(WorkflowStep.Create(
                _workflow.Id, "Classify", StepType.Manual, 1, activityId: "C1", stageType: "DOCUMENT_CLASSIFICATION", actionsJson: actions));
            var (repository, repositoryStub) = StubProxy<IWorkflowRepository>.Create();
            repositoryStub.Handlers["GetByIdWithStepsAsync"] = _ => Task.FromResult<WorkflowEntity?>(_workflow);
            var (json, jsonStub) = StubProxy<IWorkflowJsonStorageService>.Create();
            jsonStub.Handlers["GetWorkflowJsonAsync"] = _ => Task.FromResult<string?>(Json(settings));
            _service = new WorkflowClassificationStepService(
                repository, StubProxy<IApAgentJobProgressService>.Create().Instance, StubProxy<IWorkflowApAgentMoveNextService>.Create().Instance,
                json, Classifier, Env, StubProxy<IAgentTicketSummaryWriter>.Create().Instance, NullLogger<WorkflowClassificationStepService>.Instance);
        }

        public FakeEnv Env { get; } = new();
        public FakeClassifier Classifier { get; } = new();

        public Task ExecuteAsync() => _service.ExecuteAsync(
            new WorkflowClassificationStepJobArgs(_workflow.TenantId, Guid.NewGuid(), _workflow.Id, Guid.NewGuid(), "C1"), "job-1");
    }

    private sealed class FakeClassifier : IDocumentClassifier
    {
        public List<string?> Files { get; } = [];
        public Func<DocumentClassification> Answer { get; set; } = () => new DocumentClassification("matched", "invoice", "Invoice", "matched", null);

        public Task<DocumentClassification> ClassifyAsync(
            Guid tenantId, IReadOnlyList<WorkflowClassificationJson.Category> categories, string? filePath,
            IReadOnlyList<KeyValuePair<string, string>> formFields, CancellationToken cancellationToken = default)
        {
            Files.Add(filePath);
            return Task.FromResult(Answer());
        }

        public Task<JsonObject> TuneAsync(Guid tenantId, string label, string description, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakeHttp(HttpStatusCode status, string answer) : HttpMessageHandler, IHttpClientFactory
    {
        public HttpRequestMessage? Request { get; private set; }
        public string? Body { get; private set; }

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Request = request;
            Body = await request.Content!.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(status) { Content = new StringContent(answer, Encoding.UTF8, "application/json") };
        }
    }
}
