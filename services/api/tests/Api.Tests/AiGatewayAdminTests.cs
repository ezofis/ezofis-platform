using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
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
        Assert.Equal(new[] { "ai-gateway" }, StaffController.Sections.Select(s => s.Id));
    }
}
