using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Live progress of a running Agent step: the label mapping (allow-listed, clipped arguments) and the client calls behind it.</summary>
public sealed class AgentLiveStepsTests
{
    private static JsonElement Trace(string stepsJson) => JsonDocument.Parse($"{{\"steps\":{stepsJson}}}").RootElement.Clone();

    private static string[] Labels(string stepsJson) => AgentLiveSteps.FromTrace(Trace(stepsJson)).Select(s => s.Label).ToArray();

    [Fact]
    public void A_run_with_no_steps_yet_is_starting()
    {
        var steps = AgentLiveSteps.FromTrace(Trace("[]"));
        var only = Assert.Single(steps);
        Assert.Equal("current", only.Kind);
        Assert.Equal("Starting", only.Label);
        Assert.Null(only.Ms);
        Assert.Single(AgentLiveSteps.FromTrace(default));
    }

    [Fact]
    public void Steps_become_labels_with_their_duration_and_one_current_line_last()
    {
        var steps = AgentLiveSteps.FromTrace(Trace("""
            [{"seq":1,"kind":"model_call","ms":4000,"at":"2026-11-15T10:00:04Z"},
             {"seq":2,"kind":"tool_call","name":"read_document","ms":12,"arguments":{"doc_id":"rfq.pdf","page":3}},
             {"seq":3,"kind":"tool_call","name":"search_memory","ms":30,"arguments":{"query":"Wittur SGV2 1S-L door operator","collection":"ftl-price-book"}}]
            """));
        Assert.Equal(new[] { "Thinking", "Reading rfq.pdf (page 3)", "Searching ftl-price-book for 'Wittur SGV2 1S-L door operator'", "Thinking" }, steps.Select(s => s.Label));
        Assert.Equal(4000, steps[0].Ms);
        Assert.Equal(DateTimeOffset.Parse("2026-11-15T10:00:04Z"), steps[0].At);
        Assert.Equal("current", steps[^1].Kind);
        Assert.Null(steps[^1].Ms);
    }

    [Fact]
    public void After_a_model_call_the_current_line_is_the_tools_it_asked_for()
    {
        Assert.Equal("Running the tools the model asked for", Labels("""[{"kind":"model_call","ms":10}]""")[^1]);
        Assert.Equal("Thinking", Labels("""[{"kind":"model_call","ms":10},{"kind":"tool_call","name":"calculate","ms":1}]""")[^1]);
    }

    [Fact]
    public void Validator_repair_and_failed_model_calls_have_plain_labels()
    {
        var l = Labels("""
            [{"kind":"validator","accepted":false,"issues":[{"message":"secret-looking text"}]},{"kind":"repair","round":1,"errors":["x"]},
             {"kind":"model_call","status":"failed","failure_kind":"model_unavailable"}]
            """);
        Assert.Equal(new[] { "Checking the answer against the rules", "Correcting the answer", "The model call failed, trying again", "Thinking" }, l);
        Assert.DoesNotContain(l, x => x.Contains("secret"));
    }

    [Fact]
    public void Only_allow_listed_arguments_are_shown_and_they_are_clipped_and_single_line()
    {
        var longQuery = new string('q', 200);
        var l = Labels("""
            [{"kind":"tool_call","name":"search_rules","arguments":{"query":"@@Q@@","api_key":"sk-should-not-show"}},
             {"kind":"tool_call","name":"submit_output","arguments":{"output":{"customer_name":"Private Customer Ltd"}}},
             {"kind":"tool_call","name":"get_rule","arguments":{"rule_key":"QUAL-001"}},
             {"kind":"tool_call","name":"load_skill","arguments":{"name":"step-1\nground"}}]
            """.Replace("@@Q@@", longQuery));
        Assert.StartsWith("Searching the rules for 'qqqq", l[0]);
        Assert.True(l[0].Length < 130);
        Assert.Contains("…", l[0]);
        Assert.Equal("Submitting the answer", l[1]);
        Assert.Equal("Reading rule QUAL-001", l[2]);
        Assert.Equal("Reading the guidance 'step-1 ground'", l[3]);
        Assert.All(l, x => { Assert.DoesNotContain("sk-should", x); Assert.DoesNotContain("Private Customer", x); });
    }

    [Fact]
    public void An_unknown_tool_shows_only_its_name_and_engine_bookkeeping_rows_are_skipped()
    {
        var l = Labels("""
            [{"kind":"tool_call","name":null,"event":"input_notes"},
             {"kind":"tool_call","name":"fetch_price","arguments":{"sku":"A-123","token":"abc"}}]
            """);
        Assert.Equal(new[] { "Using fetch price", "Thinking" }, l);
    }

    [Fact]
    public void The_same_label_twice_in_a_row_is_one_line_with_the_durations_added()
    {
        var steps = AgentLiveSteps.FromTrace(Trace("""[{"kind":"model_call","ms":1000},{"kind":"model_call","ms":2500},{"kind":"validator","ms":5}]"""));
        Assert.Equal(new[] { "Thinking", "Checking the answer against the rules", "Thinking" }, steps.Select(s => s.Label));
        Assert.Equal(3500, steps[0].Ms);
    }

    [Fact]
    public void A_very_long_run_keeps_only_the_latest_steps()
    {
        var many = string.Join(",", Enumerable.Range(1, 120).Select(i => "{\"kind\":\"tool_call\",\"name\":\"read_document\",\"ms\":1,\"arguments\":{\"doc_id\":\"d" + i + "\"}}"));
        var steps = AgentLiveSteps.FromTrace(Trace($"[{many}]"));
        Assert.Equal(AgentLiveSteps.MaxSteps + 1, steps.Count);
        Assert.Equal("Reading d120", steps[^2].Label);
    }

    // ---------------------------------------------------------------- the client

    private sealed class Script(params (string Contains, HttpStatusCode Status, string Body)[] routes) : HttpMessageHandler
    {
        public List<HttpRequestMessage> Seen { get; } = new();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Seen.Add(request);
            var hit = routes.FirstOrDefault(r => request.RequestUri!.ToString().Contains(r.Contains));
            return Task.FromResult(new HttpResponseMessage(hit.Contains == null ? HttpStatusCode.NotFound : hit.Status) { Content = new StringContent(hit.Body ?? "", Encoding.UTF8, "application/json") });
        }
    }

    private static readonly Guid Tenant = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private static AgentRunClient Client(HttpMessageHandler handler)
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["AgentBuilder:Enabled"] = "true" }).Build();
        return new AgentRunClient(new HttpClient(handler), MsOptions.Create(new AgentRunClientOptions { BaseUrl = "http://agents.test", GatewayKey = "k" }),
            MsOptions.Create(new AgentsChatOptions()), MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 20 }), tenant, config, NullLogger<AgentRunClient>.Instance);
    }

    private const string RunId = "9e4a87d2-0000-4000-8000-000000000001";

    [Fact]
    public async Task A_running_run_is_found_by_ticket_and_node_and_its_steps_are_read()
    {
        var instance = Guid.NewGuid();
        var handler = new Script(
            ("agent-runs?instance_id=", HttpStatusCode.OK, $$"""{"runs":[{"id":"{{RunId}}","status":"running","started_at":"2026-11-15T10:00:00+00:00"}],"next_cursor":null}"""),
            ($"agent-runs/{RunId}?detail=summary", HttpStatusCode.OK, """{"run":{"run_id":"x","status":"running"},"trace":{"steps":[{"kind":"model_call","ms":900}]}}"""));
        var live = await Client(handler).GetLiveAsync(instance, "agb ftl/qualify", default);

        Assert.NotNull(live);
        Assert.Equal(RunId, live!.RunId);
        Assert.Equal("running", live.Status);
        Assert.Equal(new[] { "Thinking", "Running the tools the model asked for" }, live.Steps.Select(s => s.Label));
        var list = handler.Seen[0];
        Assert.Equal(HttpMethod.Get, list.Method);
        Assert.Contains($"instance_id={instance:D}", list.RequestUri!.Query);
        Assert.Contains("activity_id=" + Uri.EscapeDataString(AgentRunKeys.Safe("agb ftl/qualify")), list.RequestUri.Query); // the same id the run was created with
        Assert.Contains("limit=1", list.RequestUri.Query);
        Assert.Equal("workflow_engine", list.Headers.GetValues("X-Actor-Role").Single()); // read-only engine identity
        Assert.Contains(Tenant.ToString("D"), list.RequestUri.AbsolutePath);
    }

    [Theory]
    [InlineData("succeeded")]
    [InlineData("failed")]
    [InlineData("review")]
    public async Task A_finished_run_has_no_live_progress_and_its_steps_are_not_fetched(string status)
    {
        var handler = new Script(("agent-runs?instance_id=", HttpStatusCode.OK, "{\"runs\":[{\"id\":\"" + RunId + "\",\"status\":\"" + status + "\"}]}"));
        Assert.Null(await Client(handler).GetLiveAsync(Guid.NewGuid(), "n1", default));
        Assert.Single(handler.Seen);
    }

    [Fact]
    public async Task No_run_for_the_node_means_no_live_progress()
    {
        Assert.Null(await Client(new Script(("agent-runs?instance_id=", HttpStatusCode.OK, """{"runs":[]}"""))).GetLiveAsync(Guid.NewGuid(), "n1", default));
        Assert.Null(await Client(new Script()).GetLiveAsync(Guid.NewGuid(), "n1", default)); // 404 from the service
    }

    [Fact]
    public async Task A_service_error_is_an_agent_run_client_exception_not_a_silent_null()
    {
        var handler = new Script(("agent-runs?instance_id=", HttpStatusCode.InternalServerError, """{"detail":"boom"}"""));
        await Assert.ThrowsAsync<AgentRunClientException>(() => Client(handler).GetLiveAsync(Guid.NewGuid(), "n1", default));
    }

    [Fact]
    public async Task The_step_service_passes_the_question_to_the_run_client_and_never_writes_a_summary_row()
    {
        var env = new FakeEnv();
        var summary = new FakeSummary();
        var live = new AgentLiveRun(RunId, "running", null, new[] { new AgentLiveStep("current", "Starting", null, null) });
        var runs = new LiveRuns(live);
        var service = new AgentStepService(env, runs, StubProxy<IApAgentJobProgressService>.Create().Instance, MsOptions.Create(new AgentEngineOptions()),
            NullLogger<AgentStepService>.Instance, new FakeMapper(), summary, summary);
        var instance = Guid.NewGuid();
        Assert.Same(live, await service.GetLiveRunAsync(instance, "n1", default));
        Assert.Equal((instance, "n1"), runs.Asked);
        Assert.Empty(summary.Upserts);
    }

    private sealed class LiveRuns(AgentLiveRun live) : IAgentRunClient
    {
        public (Guid, string) Asked;
        public Task<AgentLiveRun?> GetLiveAsync(Guid instanceId, string activityId, CancellationToken cancellationToken = default) { Asked = (instanceId, activityId); return Task.FromResult<AgentLiveRun?>(live); }
        public Task<AgentRunStartResult> StartAsync(AgentRunRequest request, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentRunEnvelope?> GetAsync(string runId, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public Task<AgentRunEnvelope> WaitAsync(string runId, TimeSpan timeout, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
