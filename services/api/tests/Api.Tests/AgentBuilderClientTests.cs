using System.Net;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

/// <summary>Package P2-D: AgentBuilderClient headers, URL and error mapping; fixtures from contracts/agent-builder.</summary>
public class AgentBuilderClientTests
{
    private static AgentBuilderCaller Caller(bool staff = false, params string[] actions) =>
        new(Tenant, UserId.ToString("D"), staff, actions, "corr-1");

    [Fact]
    public async Task Request_GoesToTheTenantsInternalRoute_WithTheServerComputedHeaders()
    {
        var handler = new StubHandler();
        var reply = await RealClient(handler).SendAsync(Caller(false, "edit", "view"), HttpMethod.Get, "agents?status=published", null, default);

        Assert.Equal(200, reply.Status);
        Assert.Equal($"http://agents:8000/internal/agent-builder/tenants/{Tenant:D}/agents?status=published", handler.Request!.RequestUri!.ToString());
        var h = handler.Request.Headers;
        Assert.Equal(Key, h.GetValues("X-Gateway-Key").Single());
        Assert.Equal("tenant_user", h.GetValues("X-Actor-Role").Single());
        Assert.Equal("view,edit", h.GetValues("X-Actor-Perms").Single()); // canonical order, only known actions
        Assert.Equal(UserId.ToString("D"), h.GetValues("X-Actor").Single());
        Assert.Equal("corr-1", h.GetValues("X-Correlation-ID").Single());
    }

    [Fact]
    public async Task ATenantAdministrator_IsFlagged_ButStillSentAsATenantUser()
    {
        var handler = new StubHandler();
        await RealClient(handler).SendAsync(
            new AgentBuilderCaller(Tenant, UserId.ToString("D"), false, new[] { "view" }, "corr-1", IsTenantAdmin: true), HttpMethod.Get, "agents", null, default);
        var h = handler.Request!.Headers;
        Assert.Equal("tenant_user", h.GetValues("X-Actor-Role").Single());
        Assert.Equal("true", h.GetValues("X-Actor-Tenant-Admin").Single());
    }

    [Fact]
    public async Task AnOrdinaryUser_IsNeverFlaggedAsAdministrator()
    {
        var handler = new StubHandler();
        await RealClient(handler).SendAsync(Caller(false, "view"), HttpMethod.Get, "agents", null, default);
        Assert.False(handler.Request!.Headers.Contains("X-Actor-Tenant-Admin"));
    }

    [Fact]
    public async Task UnknownActionsInTheCallerAreNeverSent()
    {
        var handler = new StubHandler();
        await RealClient(handler).SendAsync(Caller(false, "view", "root", "ADMIN"), HttpMethod.Get, "agents", null, default);
        Assert.Equal("view", handler.Request!.Headers.GetValues("X-Actor-Perms").Single());
    }

    [Theory]
    [InlineData("", "key")]
    [InlineData("http://agents:8000/chat", "")]
    public async Task NoKeyOrNoAddress_Is503_WithoutCallingAnything(string chat, string key)
    {
        var handler = new StubHandler();
        var reply = await RealClient(handler, key: key, chat: chat).SendAsync(Caller(), HttpMethod.Get, "agents", null, default);
        Assert.Equal(503, reply.Status);
        Assert.Contains("agents_unavailable", reply.Body);
        Assert.Null(handler.Request);
    }

    [Theory]
    [InlineData(404, 404)]
    [InlineData(409, 409)]
    [InlineData(422, 422)]
    [InlineData(429, 429)]
    [InlineData(500, 503)]
    [InlineData(502, 503)]
    [InlineData(401, 503)]
    public async Task ErrorMapping(int agents, int mapped)
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage((HttpStatusCode)agents) { Content = new StringContent("{\"detail\":\"secret stack trace\"}") } };
        var reply = await RealClient(handler).SendAsync(Caller(), HttpMethod.Get, "agents", null, default);
        Assert.Equal(mapped, reply.Status);
        if (mapped == 503)
            Assert.DoesNotContain("secret", reply.Body); // never a stack trace or prompt
    }

    [Fact]
    public async Task AnUnreachableAgentsService_Is503()
    {
        var handler = new ThrowingHandler();
        var reply = await RealClient(handler).SendAsync(Caller(), HttpMethod.Get, "agents", null, default);
        Assert.Equal(503, reply.Status);
        Assert.Contains("agents_unavailable", reply.Body);
    }

    [Fact]
    public async Task TheGatewayKeyFallsBackToTheAiGatewayKey()
    {
        var handler = new StubHandler();
        var client = new AgentBuilderClient(new HttpClient(handler),
            Microsoft.Extensions.Options.Options.Create(new SaaSApp.Api.AgentBuilder.AgentBuilderOptions()),
            Microsoft.Extensions.Options.Options.Create(new SaaSApp.Api.Options.AiGatewayAdminOptions { AdminKey = "from-ai-gateway-key-0000000" }),
            Microsoft.Extensions.Options.Options.Create(new SaaSApp.SharedKernel.Options.AgentsChatOptions { ChatUrl = "http://agents:8000/chat" }),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<AgentBuilderClient>.Instance);
        await client.SendAsync(Caller(), HttpMethod.Get, "agents", null, default);
        Assert.Equal("from-ai-gateway-key-0000000", handler.Request!.Headers.GetValues("X-Gateway-Key").Single());
    }

    [Fact]
    public async Task ContractFixtures_PassThroughTheClientUnchanged()
    {
        var dir = FindFixtures();
        foreach (var file in new[] { "agents.list.json", "versions.ftl-qualify.json", "publish.response.json", "run-record.ftl-qualify.qualify.json" })
        {
            var json = await File.ReadAllTextAsync(Path.Combine(dir, file));
            var handler = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) } };
            var reply = await RealClient(handler).SendAsync(Caller(true), HttpMethod.Get, "x", null, default);
            Assert.Equal(json, reply.Body);
        }
    }

    /// <summary>Optional: run against contracts/agent-builder/fake-agents when FAKE_AGENTS_URL is set (skipped otherwise).</summary>
    [Fact]
    public async Task AgainstTheFakeAgentsServer_WhenAvailable()
    {
        var url = Environment.GetEnvironmentVariable("FAKE_AGENTS_URL");
        if (string.IsNullOrWhiteSpace(url))
            return;

        var client = RealClient(new HttpClientHandler(), chat: url.TrimEnd('/') + "/chat");
        var tenant = Tenant;
        var list = await client.SendAsync(new AgentBuilderCaller(tenant, UserId.ToString("D"), false, new[] { "view" }, "c1"), HttpMethod.Get, "agents?status=published", null, default);
        Assert.Equal(200, list.Status);
        Assert.Contains("ftl-qualify", list.Body);

        // the fake server checks roles and actions loosely: no view action -> 403
        var denied = await client.SendAsync(new AgentBuilderCaller(tenant, UserId.ToString("D"), false, new string[0], "c2"), HttpMethod.Get, "agents?status=published", null, default);
        Assert.Equal(403, denied.Status);

        var run = await client.SendAsync(new AgentBuilderCaller(tenant, UserId.ToString("D"), false, new[] { "view", "create" }, "c3"), HttpMethod.Post, "agent-runs",
            "{\"agent\":\"ftl-qualify\",\"inputs\":{\"files\":[]},\"mode\":\"async\",\"idempotency_key\":\"k-" + Guid.NewGuid().ToString("N") + "\"}", default);
        Assert.Equal(202, run.Status);
        Assert.Contains("run_id", run.Body);
    }

    /// <summary>P2-I: the proxy against the REAL agents routers (services/agents/scripts/agent_builder_local_server.py: scripted model, scratch Postgres).</summary>
    [Fact]
    public async Task AgainstTheRealAgentsServer_WhenAvailable()
    {
        var url = Environment.GetEnvironmentVariable("AGENT_E2E_URL");
        var key = Environment.GetEnvironmentVariable("AGENT_E2E_KEY");
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(key))
            return;

        var client = RealClient(new HttpClientHandler(), key: key, chat: url.TrimEnd('/') + "/chat");
        var list = await client.SendAsync(Caller(false, "view"), HttpMethod.Get, "agents?status=published", null, default);
        Assert.Equal(200, list.Status);
        Assert.Contains("ftl-qualify", list.Body);
        Assert.Contains("document-preparation", list.Body);

        // role -> permission enforcement is in the agents service: no action, no access; the proxy never sends tenant_admin
        var denied = await client.SendAsync(Caller(false), HttpMethod.Get, "agents?status=published", null, default);
        Assert.Equal(403, denied.Status);
        var otherTenant = await client.SendAsync(new AgentBuilderCaller(Guid.NewGuid(), UserId.ToString("D"), false, new[] { "view" }, "c"), HttpMethod.Get, "agents", null, default);
        Assert.DoesNotContain("ftl-qualify", otherTenant.Body); // another tenant never sees this tenant's agents

        // a run as the tenant user (create action): synchronous, files inline, no blob storage involved
        var body = "{\"agent\":\"document-preparation\",\"inputs\":{\"files\":[{\"name\":\"spec.txt\",\"content_b64\":\""
                   + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("Provide new roller guides for cars 1 to 3.\n")) + "\"}]},\"source\":{\"kind\":\"test\"}}";
        var run = await client.SendAsync(Caller(false, "view", "create"), HttpMethod.Post, "agent-runs", body, default);
        Assert.Equal(200, run.Status);
        Assert.Contains("\"outcome\":\"READY\"", run.Body.Replace(" ", ""));

        // the version summary the web reads for the layout carries the x-display hints
        using var versions = System.Text.Json.JsonDocument.Parse((await client.SendAsync(Caller(false, "view"), HttpMethod.Get, "agents/ftl-qualify/versions", null, default)).Body);
        var id = versions.RootElement.GetProperty("versions")[0].GetProperty("id").GetString();
        var summary = await client.SendAsync(Caller(false, "view"), HttpMethod.Get, $"agent-versions/{id}/summary", null, default);
        Assert.Equal(200, summary.Status);
        Assert.Contains("x-display", summary.Body);
    }

    private static string FindFixtures()
    {
        var dir = AppContext.BaseDirectory;
        while (dir != null && !Directory.Exists(Path.Combine(dir, "contracts", "agent-builder", "fixtures", "responses")))
            dir = Path.GetDirectoryName(dir);
        return dir == null ? throw new DirectoryNotFoundException("contracts/agent-builder/fixtures/responses") : Path.Combine(dir, "contracts", "agent-builder", "fixtures", "responses");
    }

    private sealed class ThrowingHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw new HttpRequestException("connection refused");
    }
}
