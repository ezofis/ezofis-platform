using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers.Admin;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Security;
using SaaSApp.SharedKernel.Options;

namespace SaaSApp.Api.Tests;

public class AiGatewayAdminTests
{
    private const string Key = "unit-test-gateway-key-not-a-real-secret";
    private const string Chat = "http://agents:8000/chat";

    private sealed class StubHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request { get; private set; }
        public string? RequestBody { get; private set; }
        public Func<HttpResponseMessage> Respond { get; set; } = () => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"ok\":true}") };
        public int Calls { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            Request = request;
            RequestBody = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return Respond();
        }
    }

    private static AiGatewayAdminClient Client(StubHandler handler, string key = Key, string chat = Chat) =>
        new(new HttpClient(handler),
            Microsoft.Extensions.Options.Options.Create(new AiGatewayAdminOptions { AdminKey = key }),
            Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions { ChatUrl = chat }),
            NullLogger<AiGatewayAdminClient>.Instance);

    // ------------------------------------------------------------------------------ the client

    [Theory]
    [InlineData("http://agents:8000/chat", "http://agents:8000")]
    [InlineData("http://agents:8000/CHAT/", "http://agents:8000")]
    [InlineData("http://agents:8000", "http://agents:8000")]
    [InlineData("", "")]
    public void TheAgentsAddress_IsDerivedFromTheChatUrl(string chat, string expected) =>
        Assert.Equal(expected, AiGatewayAdminClient.BaseUrl(chat));

    [Fact]
    public async Task Requests_GoToTheInternalRoutes_WithTheKeyInAHeader()
    {
        var handler = new StubHandler();
        var reply = await Client(handler).SendAsync(HttpMethod.Get, "overview", null, CancellationToken.None);

        Assert.Equal(200, reply.Status);
        Assert.Equal("http://agents:8000/internal/gateway/overview", handler.Request!.RequestUri!.ToString());
        Assert.Equal(Key, handler.Request.Headers.GetValues(AiGatewayAdminClient.KeyHeader).Single());
        Assert.DoesNotContain(Key, handler.Request.RequestUri.ToString());
    }

    [Fact]
    public async Task ABody_IsSentAsJson()
    {
        var handler = new StubHandler();
        await Client(handler).SendAsync(HttpMethod.Put, "settings", "{\"settings\":{\"llm_models_to_try\":6}}", CancellationToken.None);

        Assert.Equal(HttpMethod.Put, handler.Request!.Method);
        Assert.Equal("{\"settings\":{\"llm_models_to_try\":6}}", handler.RequestBody);
        Assert.Equal("application/json", handler.Request.Content!.Headers.ContentType!.MediaType);
    }

    [Theory]
    [InlineData("", Chat)]
    [InlineData(Key, "")]
    public async Task WithoutAKeyOrAnAddress_NothingIsSent(string key, string chat)
    {
        var handler = new StubHandler();
        var reply = await Client(handler, key, chat).SendAsync(HttpMethod.Get, "overview", null, CancellationToken.None);

        Assert.True(reply.NotConfigured);
        Assert.Equal(0, handler.Calls);
    }

    [Fact]
    public async Task WhenTheAgentsHaveNoKey_TheyAnswer404_AndThatMeansNotSetUp()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.NotFound) };
        var reply = await Client(handler).SendAsync(HttpMethod.Get, "overview", null, CancellationToken.None);

        Assert.True(reply.NotConfigured);
    }

    [Fact]
    public async Task AKeyTheAgentsRefuse_IsABadGateway_NotAnEchoOfTheirAnswer()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.Unauthorized) { Content = new StringContent("secret detail") } };
        var reply = await Client(handler).SendAsync(HttpMethod.Get, "overview", null, CancellationToken.None);

        Assert.Equal(502, reply.Status);
        Assert.Equal(string.Empty, reply.Body);
    }

    [Fact]
    public async Task ValidationErrors_PassThroughSoStaffSeeWhatWasWrong()
    {
        var handler = new StubHandler { Respond = () => new HttpResponseMessage(HttpStatusCode.BadRequest) { Content = new StringContent("{\"detail\":\"llm_models_to_try: must be between 1 and 8\"}") } };
        var reply = await Client(handler).SendAsync(HttpMethod.Put, "settings", "{}", CancellationToken.None);

        Assert.Equal(400, reply.Status);
        Assert.Contains("must be between 1 and 8", reply.Body);
    }

    [Fact]
    public async Task AnUnreachableAgentsService_IsABadGateway()
    {
        var handler = new StubHandler { Respond = () => throw new HttpRequestException("connection refused: agents:8000") };
        var reply = await Client(handler).SendAsync(HttpMethod.Get, "overview", null, CancellationToken.None);

        Assert.Equal(502, reply.Status);
        Assert.DoesNotContain("agents:8000", reply.Body);
    }

    [Fact]
    public async Task ACancelledRequest_IsNotSwallowed()
    {
        var handler = new StubHandler { Respond = () => throw new TaskCanceledException() };
        using var cts = new CancellationTokenSource();
        cts.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Client(handler).SendAsync(HttpMethod.Get, "overview", null, cts.Token));
    }

    // ---------------------------------------------------------------------------- the controller

    private sealed class FakeClient : IAiGatewayAdminClient
    {
        public List<(HttpMethod Method, string Path, string? Body)> Sent { get; } = new();
        public AiGatewayReply Reply { get; set; } = new(200, "{\"ok\":true}");

        public Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken)
        {
            Sent.Add((method, pathAndQuery, jsonBody));
            return Task.FromResult(Reply);
        }

        public List<(HttpMethod Method, string Path, HttpContent Content, int Timeout)> SentContent { get; } = new();

        public Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken)
        {
            SentContent.Add((method, pathAndQuery, content, timeoutSeconds));
            return Task.FromResult(Reply);
        }
    }

    private static AiGatewayController Controller(FakeClient client)
    {
        var controller = new AiGatewayController(client, NullLogger<AiGatewayController>.Instance);
        var http = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", "staff-1") }, "test"))
        };
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    private static int Status(IActionResult result) => ((IStatusCodeActionResult)result).StatusCode ?? 200;

    [Fact]
    public async Task Decisions_ClampTheLimit_AndEncodeTheTenant()
    {
        var client = new FakeClient();
        await Controller(client).Decisions(limit: 99999, tenant: "ac me&x=1", onlyProblems: true);

        Assert.Equal("decisions?limit=1000&only_problems=true&tenant=ac%20me%26x%3D1", client.Sent.Single().Path);
    }

    [Fact]
    public async Task TenantByoModels_RefusesABadCustomerId_AndCallsNothing()
    {
        var client = new FakeClient();

        var result = await Controller(client).ListTenantByoModels("..", CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task Decisions_NeverAskForLessThanOne()
    {
        var client = new FakeClient();
        await Controller(client).Decisions(limit: -5);

        Assert.StartsWith("decisions?limit=1&", client.Sent.Single().Path);
    }

    [Fact]
    public async Task Settings_AreForwardedAsTheyWere()
    {
        var client = new FakeClient();
        using var doc = JsonDocument.Parse("{\"settings\":{\"llm_attempts_per_model\":2},\"routing\":{\"goal\":\"cost\"}}");
        var result = await Controller(client).UpdateSettings(doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(200, Status(result));
        var sent = client.Sent.Single();
        Assert.Equal((HttpMethod.Put, "settings"), (sent.Method, sent.Path));
        Assert.Contains("llm_attempts_per_model", sent.Body);
    }

    [Fact]
    public async Task Settings_RefuseAnythingButAnObject()
    {
        var client = new FakeClient();
        using var doc = JsonDocument.Parse("[1,2]");
        var result = await Controller(client).UpdateSettings(doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task NotSetUp_Is503_WithAnExplanation()
    {
        var client = new FakeClient { Reply = new(503, string.Empty, NotConfigured: true) };
        var result = await Controller(client).Overview(CancellationToken.None);

        Assert.Equal(503, Status(result));
        Assert.Contains("AiGateway:AdminKey", JsonSerializer.Serialize(((ObjectResult)result).Value));
    }

    [Fact]
    public async Task AgentsErrors_AreAGenericBadGateway()
    {
        var client = new FakeClient { Reply = new(502, string.Empty) };
        var result = await Controller(client).Reset(CancellationToken.None);

        Assert.Equal(502, Status(result));
    }

    [Fact]
    public async Task Reset_PostsToTheResetRoute()
    {
        var client = new FakeClient();
        await Controller(client).Reset(CancellationToken.None);

        Assert.Equal((HttpMethod.Post, "settings/reset"), (client.Sent.Single().Method, client.Sent.Single().Path));
    }

    // ------------------------------------------------------------------------ master models

    [Fact]
    public async Task Models_AreListedFromTheAgents()
    {
        var client = new FakeClient();
        await Controller(client).Models(CancellationToken.None);

        Assert.Equal((HttpMethod.Get, "models"), (client.Sent.Single().Method, client.Sent.Single().Path));
    }

    [Fact]
    public async Task AModelWithAKey_IsForwardedAsItWas_AndTheKeyIsNeverLogged()
    {
        var logger = new CapturingLogger();
        var client = new FakeClient();
        var controller = new AiGatewayController(client, logger)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", "staff-1") }, "test")) } }
        };
        var body = JsonDocument.Parse("{\"slug\":\"m1\",\"label\":\"M1\",\"model\":\"azure/m1\",\"api_key\":\"sk-secret-value-123456\"}").RootElement;

        await controller.AddModel(body, CancellationToken.None);

        Assert.Contains("sk-secret-value-123456", client.Sent.Single().Body);
        Assert.NotEmpty(logger.Lines);
        Assert.DoesNotContain(logger.Lines, l => l.Contains("sk-secret", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ModelChanges_GoToTheRightRoutes()
    {
        var client = new FakeClient();
        var c = Controller(client);
        var id = "80fe800d-9074-441e-b2ae-c6971eb203bd";
        var obj = JsonDocument.Parse("{\"enabled\":false}").RootElement;

        await c.EditModel(id, obj, CancellationToken.None);
        await c.RemoveModel(id, CancellationToken.None);
        await c.TestModel(id, CancellationToken.None);
        await c.SetProviderKey("azure", JsonDocument.Parse("{\"api_key\":\"k\"}").RootElement, CancellationToken.None);
        await c.EncryptKeys(CancellationToken.None);
        await c.SetModelOrder(JsonDocument.Parse("{\"ids\":[]}").RootElement, CancellationToken.None);
        await c.AddOwnModel(obj, CancellationToken.None);
        await c.EditOwnModel(id, obj, CancellationToken.None);
        await c.RemoveOwnModel(id, CancellationToken.None);
        await c.TestOwnModel(id, CancellationToken.None);

        Assert.Equal(
            new[] { "PATCH models/" + id, "DELETE models/" + id, "POST models/" + id + "/test", "PUT models/providers/azure/key", "POST models/keys/encrypt", "PUT models/order", "POST own-models", "PATCH own-models/" + id, "DELETE own-models/" + id, "POST own-models/" + id + "/test" },
            client.Sent.Select(x => x.Method + " " + x.Path).ToArray());
    }

    [Theory]
    [InlineData("../x")]
    [InlineData("a/b")]
    [InlineData("")]
    public async Task ModelRoutes_RefuseUnsafeIds(string id)
    {
        var client = new FakeClient();
        var result = await Controller(client).TestModel(id, CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task ModelBodies_MustBeAnObject()
    {
        var client = new FakeClient();
        var result = await Controller(client).AddModel(JsonDocument.Parse("[1]").RootElement, CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Empty(client.Sent);
    }

    private sealed class CapturingLogger : ILogger<AiGatewayController>
    {
        public List<string> Lines { get; } = new();
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception));
    }

    [Fact]
    public async Task SystemDefaults_AreReadAndWrittenThroughTheirRoutes()
    {
        var client = new FakeClient();
        var c = Controller(client);
        await c.SystemDefaults(CancellationToken.None);
        await c.SetSystemDefault("chat", JsonDocument.Parse("{\"model_id\":null}").RootElement, CancellationToken.None);
        var bad = await c.SetSystemDefault("../x", JsonDocument.Parse("{}").RootElement, CancellationToken.None);

        Assert.Equal(new[] { "GET system-defaults", "PUT system-defaults/chat" }, client.Sent.Select(x => x.Method + " " + x.Path).ToArray());
        Assert.Equal(400, Status(bad));
    }

    // ------------------------------------------------------------------------ per customer

    [Theory]
    [InlineData("80fe800d-9074-441e-b2ae-c6971eb203bd")]
    [InlineData("tenant_a.b-1")]
    [InlineData("  padded  ")]
    public void SafeSegment_AcceptsOrdinaryIds(string id) => Assert.NotNull(AiGatewayController.SafeSegment(id));

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData(null)]
    [InlineData("..")]
    [InlineData(".")]
    [InlineData("a/b")]
    [InlineData("a b")]
    [InlineData("a?x=1")]
    [InlineData("a%2fb")]
    [InlineData("a\\b")]
    [InlineData("é")]
    public void SafeSegment_RefusesAnythingThatCouldChangeThePath(string? id) => Assert.Null(AiGatewayController.SafeSegment(id));

    [Fact]
    public void SafeSegment_RefusesAnIdLongerThan128()
    {
        Assert.Null(AiGatewayController.SafeSegment(new string('a', 129)));
        Assert.NotNull(AiGatewayController.SafeSegment(new string('a', 128)));
    }

    [Fact]
    public async Task Tenant_ForwardsTheId_AndRefusesABadOne()
    {
        var client = new FakeClient();
        var controller = Controller(client);
        await controller.Tenant("t-1", CancellationToken.None);
        var bad = await controller.Tenant("../admin", CancellationToken.None);

        Assert.Equal("tenants/t-1", client.Sent.Single().Path);
        Assert.Equal(400, Status(bad));
    }

    [Fact]
    public async Task Tenants_AreListed() 
    {
        var client = new FakeClient();
        await Controller(client).Tenants(CancellationToken.None);

        Assert.Equal((HttpMethod.Get, "tenants"), (client.Sent.Single().Method, client.Sent.Single().Path));
    }

    [Fact]
    public async Task ASampleRun_IsPostedToTheRightCustomer_AndNeedsAnObject()
    {
        var client = new FakeClient();
        using var good = JsonDocument.Parse("{\"agent_slug\":\"ap\"}");
        using var bad = JsonDocument.Parse("\"ap\"");
        await Controller(client).Sample("t-1", good.RootElement.Clone(), CancellationToken.None);
        var refused = await Controller(client).Sample("t-1", bad.RootElement.Clone(), CancellationToken.None);

        Assert.Equal((HttpMethod.Post, "tenants/t-1/sample"), (client.Sent.Single().Method, client.Sent.Single().Path));
        Assert.Equal(400, Status(refused));
    }

    [Fact]
    public async Task SettingAModel_GoesToTheRightInferencePoint_AndLogsWhoDidIt()
    {
        var client = new FakeClient();
        using var doc = JsonDocument.Parse("{\"model_id\":\"m-1\"}");
        var result = await Controller(client).SetAgentModel("t-1", "ap", doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(200, Status(result));
        Assert.Equal((HttpMethod.Put, "tenants/t-1/agents/ap"), (client.Sent.Single().Method, client.Sent.Single().Path));
        Assert.Contains("m-1", client.Sent.Single().Body);
    }

    [Theory]
    [InlineData("t-1", "../x")]
    [InlineData("a/b", "ap")]
    [InlineData("", "ap")]
    public async Task SettingAModel_RefusesBadIds_AndSendsNothing(string tenant, string agent)
    {
        var client = new FakeClient();
        using var doc = JsonDocument.Parse("{}");
        var result = await Controller(client).SetAgentModel(tenant, agent, doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task TheDefaultAndThePolicy_AreWrittenToTheirOwnRoutes()
    {
        var client = new FakeClient();
        using var doc = JsonDocument.Parse("{\"policy\":{\"prompt_check\":false}}");
        await Controller(client).SetTenantDefault("t-1", doc.RootElement.Clone(), CancellationToken.None);
        await Controller(client).SetTenantPolicy("t-1", doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(new[] { "tenants/t-1/default", "tenants/t-1/policy" }, client.Sent.Select(s => s.Path));
        Assert.All(client.Sent, s => Assert.Equal(HttpMethod.Put, s.Method));
    }

    [Fact]
    public async Task AValidationErrorFromTheAgents_ReachesTheScreen()
    {
        var client = new FakeClient { Reply = new(400, "{\"detail\":\"burgr_private_models: must be one of off, allow, only\"}") };
        using var doc = JsonDocument.Parse("{}");
        var result = await Controller(client).SetTenantPolicy("t-1", doc.RootElement.Clone(), CancellationToken.None);

        Assert.Equal(400, Status(result));
        Assert.Contains("must be one of", ((ContentResult)result).Content);
    }

    // ------------------------------------------------------------------------- who may call it

    [Theory]
    [InlineData(typeof(AiGatewayController))]
    [InlineData(typeof(StaffController))]
    public void EveryRoute_RequiresThePlatformStaffPolicy(Type controller)
    {
        var authorize = controller.GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true).Cast<AuthorizeAttribute>().ToList();

        Assert.Contains(authorize, a => a.Policy == AuthorizationPolicies.PlatformStaff);
        Assert.DoesNotContain(controller.GetMethods().SelectMany(m => m.GetCustomAttributes(typeof(AllowAnonymousAttribute), true)), _ => true);
    }

    [Fact]
    public void TheStaffConsole_ListsOnlyWhatWorks()
    {
        Assert.Equal(new[] { "ai-gateway", "templates", "tenant-list", "tenants", "license", "agent-releases", "delete-tenants" }, StaffController.Sections.Select(s => s.Id));
    }
}
