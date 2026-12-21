using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;
using MsOptions = Microsoft.Extensions.Options.Options;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Runs only when FAKE_AGENTS_URL points at contracts/agent-builder/fake-agents (see its README); otherwise reported as skipped, never as passed.</summary>
public sealed class FakeAgentsFactAttribute : FactAttribute
{
    public FakeAgentsFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FAKE_AGENTS_URL")))
            Skip = "Set FAKE_AGENTS_URL (e.g. http://localhost:8011) to run against contracts/agent-builder/fake-agents.";
    }
}

/// <summary>
/// P2-B done-when: a ticket driven through an Agent node over HTTP (the real <see cref="AgentRunClient"/>: async start, idempotency key, polling)
/// against the contract fake agents server -> qualify / needs-review / disqualify / failed routes.
/// </summary>
public sealed class AgentFakeServerIntegrationTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111"), User = Guid.NewGuid(), Wf = Guid.NewGuid(), Inst = Guid.NewGuid();

    private static IConfiguration Config(bool enabled = true) =>
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["AgentBuilder:Enabled"] = enabled ? "true" : "false" }).Build();

    /// <summary>The fake server picks its envelope from the X-Fake-Scenario header (its README also names inputs.fake_scenario, which the code does not read).</summary>
    private sealed class ScenarioHandler(string? scenario) : DelegatingHandler(new HttpClientHandler())
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (scenario != null)
                request.Headers.Add("X-Fake-Scenario", scenario);
            return base.SendAsync(request, cancellationToken);
        }
    }

    private static AgentRunClient Client(string baseUrl, bool enabled = true, string? scenario = null)
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        return new AgentRunClient(
            new HttpClient(new ScenarioHandler(scenario)),
            MsOptions.Create(new AgentRunClientOptions { BaseUrl = baseUrl, GatewayKey = "test-key" }),
            MsOptions.Create(new AgentsChatOptions()),
            MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 20 }),
            tenant,
            Config(enabled),
            NullLogger<AgentRunClient>.Instance);
    }

    private static (AgentStepService Service, FakeEnv Env, FakeSummary Summary) Rig(IAgentRunClient runs, string activityId, string scenario)
    {
        var env = new FakeEnv();
        var node = Node(activityId) with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all") } }; // no upstream step needed here
        env.Context = Context(activityId, node);
        _ = scenario;
        env.Files.Add(new AgentInputFile(Guid.NewGuid(), "rfq.pdf", "inbox/rfq.pdf", 5_000_000, "application/pdf", DateTime.UtcNow));
        var summary = new FakeSummary();
        var service = new AgentStepService(env, runs, StubProxy<IApAgentJobProgressService>.Create().Instance, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 20 }),
            NullLogger<AgentStepService>.Instance, new FakeMapper(), summary, summary);
        return (service, env, summary);
    }

    // a fresh ticket per test: the fake server keeps runs by idempotency key (instance:activity:attempt)
    private static AgentJobArgs Args(string activityId) => new(Tenant, User, Wf, Guid.NewGuid(), activityId, "form-1");

    [FakeAgentsFact]
    public async Task Fake_server_run_reaches_the_client_with_headers_inputs_and_idempotency()
    {
        var url = Environment.GetEnvironmentVariable("FAKE_AGENTS_URL")!;
        var client = Client(url, scenario: "qualify");
        var inputs = JsonSerializer.SerializeToElement(new { files = new[] { new { name = "a.pdf", blob_path = "inbox/a.pdf" } } });
        var request = new AgentRunRequest { AgentSlug = "ftl-qualify", Inputs = inputs, WorkflowId = Wf, InstanceId = Guid.NewGuid(), ActivityId = "act_qualify", CorrelationId = "job-1" };
        var first = await client.StartAsync(request);
        var second = await client.StartAsync(request); // same key -> same run
        Assert.True(first.Created);
        Assert.False(second.Created);
        Assert.Equal(first.RunId, second.RunId);
        var done = await client.WaitAsync(first.RunId, TimeSpan.FromSeconds(10));
        Assert.Equal(AgentRunStatuses.Succeeded, done.Status);
        Assert.Equal("QUALIFY", done.Outcome);
        Assert.Null(await client.GetAsync(Guid.NewGuid().ToString("D")));
    }

    [FakeAgentsTheory]
    [InlineData("ftl-qualify", "act_qualify", "qualify", "Qualify")]
    [InlineData("ftl-qualify", "act_qualify", "needs_review", "Needs review")]
    [InlineData("ftl-qualify", "act_qualify", "disqualify", "DisQualify")]
    [InlineData("ftl-qualify", "act_qualify", "review-after-repairs", "Needs review")]
    [InlineData("ftl-qualify", "act_qualify", "failed", "Needs review")]
    [InlineData("document-preparation", "act_prep", "prepared", "Ready")]
    [InlineData("document-preparation", "act_prep", "needs_ocr", "Needs review")]
    [InlineData("document-preparation", "act_prep", "failed", "Needs review")]
    public async Task A_ticket_driven_through_the_agent_node_takes_the_route_of_the_outcome(string agent, string activityId, string scenario, string expectedLabel)
    {
        _ = agent;
        var (service, env, summary) = Rig(Client(Environment.GetEnvironmentVariable("FAKE_AGENTS_URL")!, scenario: scenario), activityId, scenario);
        await service.ExecuteAsync(Args(activityId), "job-it");
        var move = Assert.Single(env.Moves);
        Assert.Equal(expectedLabel, move.Review);
        Assert.False(string.IsNullOrWhiteSpace(move.Comments));
        Assert.Single(summary.Upserts);
    }

    [Fact]
    public async Task A_tenant_where_agent_builder_is_off_never_calls_the_agents_and_routes_to_review()
    {
        // no server needed: the client refuses before any HTTP call
        var (service, env, _) = Rig(Client("http://127.0.0.1:1", enabled: false), "act_qualify", "qualify");
        await service.ExecuteAsync(Args("act_qualify"), "job-off");
        var move = Assert.Single(env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("not enabled", move.Comments);
    }

    [Fact]
    public async Task An_unconfigured_gateway_key_is_a_service_unavailable_run_failure()
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        var client = new AgentRunClient(new HttpClient(), MsOptions.Create(new AgentRunClientOptions { BaseUrl = "http://x" }), MsOptions.Create(new AgentsChatOptions()),
            MsOptions.Create(new AgentEngineOptions()), tenant, Config(), NullLogger<AgentRunClient>.Instance);
        var ex = await Assert.ThrowsAsync<AgentRunClientException>(() => client.StartAsync(new AgentRunRequest { AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }) }));
        Assert.Equal("service_unavailable", ex.Kind);
        Assert.Equal("AgentRunClientException", ex.GetType().Name);
    }

    /// <summary>Answers the start call with a created run and keeps the request body.</summary>
    private sealed class CaptureHandler : HttpMessageHandler
    {
        public string? Body { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Body = request.Content == null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return new HttpResponseMessage(System.Net.HttpStatusCode.Accepted)
            {
                Content = new StringContent("{\"run_id\":\"r1\",\"status\":\"running\",\"created\":true}", System.Text.Encoding.UTF8, "application/json"),
            };
        }
    }

    /// <summary>Answers every call after a delay, like an agents service that reads a large PDF before it answers the start call.</summary>
    private sealed class SlowHandler(TimeSpan delay) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            await Task.Delay(delay, cancellationToken);
            return new HttpResponseMessage(System.Net.HttpStatusCode.Accepted)
            {
                Content = new StringContent("{\"run_id\":\"r1\",\"status\":\"running\",\"created\":true}", System.Text.Encoding.UTF8, "application/json"),
            };
        }
    }

    private static AgentRunClient SlowClient(TimeSpan delay, int httpTimeoutSeconds, int startTimeoutSeconds)
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        return new AgentRunClient(new HttpClient(new SlowHandler(delay)),
            MsOptions.Create(new AgentRunClientOptions { BaseUrl = "http://agents", GatewayKey = "test-key", HttpTimeoutSeconds = httpTimeoutSeconds, StartTimeoutSeconds = startTimeoutSeconds }),
            MsOptions.Create(new AgentsChatOptions()), MsOptions.Create(new AgentEngineOptions()), tenant, Config(), NullLogger<AgentRunClient>.Instance);
    }

    [Fact]
    public async Task A_slow_start_waits_for_the_start_limit_not_the_normal_call_limit()
    {
        // The agents service answers after 1.5 s: longer than the normal 1 s limit, within the 5 s start limit.
        var client = SlowClient(TimeSpan.FromMilliseconds(1500), httpTimeoutSeconds: 1, startTimeoutSeconds: 5);
        var start = await client.StartAsync(new AgentRunRequest { AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }) });
        Assert.Equal("r1", start.RunId);

        // Other calls keep the normal limit.
        var ex = await Assert.ThrowsAsync<AgentRunClientException>(() => client.GetAsync("r1"));
        Assert.Equal("service_unavailable", ex.Kind);
    }

    [Fact]
    public async Task A_start_past_its_limit_is_still_service_unavailable()
    {
        var client = SlowClient(TimeSpan.FromSeconds(5), httpTimeoutSeconds: 1, startTimeoutSeconds: 1);
        var ex = await Assert.ThrowsAsync<AgentRunClientException>(
            () => client.StartAsync(new AgentRunRequest { AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }) }));
        Assert.Equal("service_unavailable", ex.Kind);
    }

    [Fact]
    public void The_start_call_waits_longer_than_other_calls_by_default()
    {
        var defaults = new AgentRunClientOptions();
        Assert.Equal(30, defaults.HttpTimeoutSeconds);
        Assert.True(defaults.StartTimeoutSeconds >= 120, "a large PDF takes about a minute to read before the agents service answers");
    }

    [Theory]
    [InlineData(AgentOcrModes.Off, true)]
    [InlineData(AgentOcrModes.Auto, false)]
    [InlineData(null, false)]
    public async Task Only_ocr_off_is_sent_to_the_agents_service(string? ocr, bool sent)
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        var handler = new CaptureHandler();
        var client = new AgentRunClient(new HttpClient(handler), MsOptions.Create(new AgentRunClientOptions { BaseUrl = "http://agents", GatewayKey = "test-key" }),
            MsOptions.Create(new AgentsChatOptions()), MsOptions.Create(new AgentEngineOptions()), tenant, Config(), NullLogger<AgentRunClient>.Instance);
        await client.StartAsync(new AgentRunRequest { AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }), Ocr = ocr });
        var body = JsonNode.Parse(handler.Body!)!;
        Assert.Equal(sent ? "off" : null, body["overrides"]?["ocr"]?.GetValue<string>());
    }

    [Fact]
    public async Task The_nodes_master_forms_are_sent_as_record_sources()
    {
        var (tenant, stub) = StubProxy<ITenantContext>.Create();
        stub.Handlers["get_TenantId"] = _ => (Guid?)Tenant;
        var handler = new CaptureHandler();
        var client = new AgentRunClient(new HttpClient(handler), MsOptions.Create(new AgentRunClientOptions { BaseUrl = "http://agents", GatewayKey = "test-key" }),
            MsOptions.Create(new AgentsChatOptions()), MsOptions.Create(new AgentEngineOptions()), tenant, Config(), NullLogger<AgentRunClient>.Instance);
        const string form = "85dc9cd7-63ef-4d19-a23e-b13159c87534";
        await client.StartAsync(new AgentRunRequest
        {
            AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }),
            RecordSources = new Dictionary<string, string> { ["po_master"] = form },
        });
        Assert.Equal(form, JsonNode.Parse(handler.Body!)!["overrides"]?["record_sources"]?["po_master"]?.GetValue<string>());

        // One of the agent's own tables goes through unchanged: the agents service reads it.
        await client.StartAsync(new AgentRunRequest
        {
            AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }),
            RecordSources = new Dictionary<string, string> { ["matter_master"] = "agent:table-4-matters" },
        });
        Assert.Equal("agent:table-4-matters", JsonNode.Parse(handler.Body!)!["overrides"]?["record_sources"]?["matter_master"]?.GetValue<string>());

        await client.StartAsync(new AgentRunRequest { AgentSlug = "a", Inputs = JsonSerializer.SerializeToElement(new { }) });
        Assert.Null(JsonNode.Parse(handler.Body!)!["overrides"]?["record_sources"]);
    }

    [Theory]
    [InlineData("http://agents:8000/chat", "http://agents:8000")]
    [InlineData("http://agents:8000/chat/", "http://agents:8000")]
    [InlineData("http://agents:8000", "http://agents:8000")]
    [InlineData(null, "")]
    public void Base_url_is_the_agents_origin_without_chat(string? chat, string expected) => Assert.Equal(expected, AgentRunClient.BaseUrlFromChatUrl(chat));

    [Fact]
    public void Run_envelope_is_read_from_a_run_record_or_a_bare_envelope()
    {
        var env = Envelope("ftl-qualify.qualify");
        var bare = JsonSerializer.Serialize(env);
        Assert.Equal("QUALIFY", AgentRunClient.ParseEnvelope(bare).Outcome);
        var record = ReadFixture("responses", "run-record.ftl-qualify.qualify.json");
        Assert.Equal("QUALIFY", AgentRunClient.ParseEnvelope(record).Outcome);
    }

    [Theory]
    [InlineData("false", null, false)]
    [InlineData("true", null, true)]
    [InlineData("true", "11111111-1111-1111-1111-111111111111", true)]
    [InlineData("true", "22222222-2222-2222-2222-222222222222", false)]
    [InlineData("true", "22222222-2222-2222-2222-222222222222,11111111-1111-1111-1111-111111111111", true)]
    public void Flag_follows_enabled_and_the_optional_tenant_list(string enabled, string? tenants, bool expected)
    {
        var data = new Dictionary<string, string?> { ["AgentBuilder:Enabled"] = enabled };
        if (tenants != null)
            data["AgentBuilder:TenantIds"] = tenants;
        Assert.Equal(expected, AgentBuilderFlag.IsEnabled(new ConfigurationBuilder().AddInMemoryCollection(data).Build(), Tenant));
    }

    [Fact]
    public void Flag_is_off_by_default() =>
        Assert.False(AgentBuilderFlag.IsEnabled(new ConfigurationBuilder().Build(), Tenant));
}

public sealed class FakeAgentsTheoryAttribute : TheoryAttribute
{
    public FakeAgentsTheoryAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FAKE_AGENTS_URL")))
            Skip = "Set FAKE_AGENTS_URL (e.g. http://localhost:8011) to run against contracts/agent-builder/fake-agents.";
    }
}
