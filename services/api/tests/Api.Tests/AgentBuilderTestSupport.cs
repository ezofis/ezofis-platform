using System.Net;
using System.Security.Claims;
using Azure.Storage.Blobs;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.BlobStorage;
using SaaSApp.MultiTenancy;
using SaaSApp.SharedKernel.Options;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Tests;

/// <summary>Shared fakes for the Agent Builder API tests (package P2-D).</summary>
internal static class AgentBuilderTestSupport
{
    public static readonly Guid Tenant = Guid.Parse("11111111-1111-4111-8111-111111111111");
    public static readonly Guid UserId = Guid.Parse("22222222-2222-4222-8222-222222222222");
    public const string Key = "unit-test-gateway-key-not-a-real-secret";

    public sealed class FakeAuthorizer : IAgentBuilderAuthorizer
    {
        private readonly AgentPermissions _perms;
        public FakeAuthorizer(bool staff, params string[] actions) =>
            _perms = new AgentPermissions(staff, new HashSet<string>(actions, StringComparer.OrdinalIgnoreCase));
        private FakeAuthorizer(AgentPermissions perms) => _perms = perms;
        /// <summary>A Tenant Admin of the tenant (not EZOFIS staff).</summary>
        public static FakeAuthorizer AsTenantAdmin(params string[] actions) =>
            new(new AgentPermissions(false, new HashSet<string>(actions, StringComparer.OrdinalIgnoreCase), IsTenantAdmin: true));
        public Task<AgentPermissions> GetPermissionsAsync(CancellationToken cancellationToken = default) => Task.FromResult(_perms);
        public Task<bool> HasAsync(string action, CancellationToken cancellationToken = default) => Task.FromResult(_perms.Has(action));
    }

    public sealed class FakeTenant : ITenantProvider
    {
        public Guid? Id { get; set; } = Tenant;
        public Guid? GetTenantId() => Id;
    }

    public sealed class FakeBlobs : IEzofisBlobStorageService
    {
        public bool IsConfigured => false;
        public BlobContainerClient GetTenantContainer(Guid tenantId, bool createIfNotExists = true) => throw new NotSupportedException();
        public BlobClient GetBlobClient(Guid tenantId, string blobPath, bool createContainerIfNotExists = true) => throw new NotSupportedException();
    }

    public sealed class RecordingClient : IAgentBuilderClient
    {
        public List<(AgentBuilderCaller Caller, HttpMethod Method, string Path, string? Body)> Calls { get; } = new();
        public Func<string, AgentBuilderReply> Respond { get; set; } = path =>
            new AgentBuilderReply(200, path.Contains("versions") && !path.Contains("publish") ? "{\"versions\":[]}" : path.StartsWith("agents?") ? "{\"agents\":[]}" : "{}");

        /// <summary>The extra headers of each call (same order as <see cref="Calls"/>; empty when none).</summary>
        public List<IReadOnlyDictionary<string, string>> Headers { get; } = new();

        public Task<AgentBuilderReply> SendAsync(AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken) =>
            SendAsync(caller, method, pathAndQuery, jsonBody, null, cancellationToken);

        public Task<AgentBuilderReply> SendAsync(
            AgentBuilderCaller caller, HttpMethod method, string pathAndQuery, string? jsonBody, IReadOnlyDictionary<string, string>? headers, CancellationToken cancellationToken)
        {
            Calls.Add((caller, method, pathAndQuery, jsonBody));
            Headers.Add(headers ?? new Dictionary<string, string>());
            return Task.FromResult(Respond(pathAndQuery));
        }
    }

    public sealed class StubHandler : HttpMessageHandler
    {
        public HttpRequestMessage? Request { get; private set; }
        public string? RequestBody { get; private set; }
        public Func<HttpResponseMessage> Respond { get; set; } = () => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") };

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Request = request;
            RequestBody = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
            return Respond();
        }
    }

    public static AgentBuilderOptions Opts(bool enabled = true, params string[] tenantIds) =>
        new() { Enabled = enabled, TenantIds = tenantIds.ToList() };

    public static AgentBuilderClient RealClient(HttpMessageHandler handler, string key = Key, string chat = "http://agents:8000/chat", AgentBuilderOptions? options = null) =>
        new(new HttpClient(handler),
            Microsoft.Extensions.Options.Options.Create(options ?? new AgentBuilderOptions { GatewayKey = key }),
            Microsoft.Extensions.Options.Options.Create(new AiGatewayAdminOptions()),
            Microsoft.Extensions.Options.Options.Create(new AgentsChatOptions { ChatUrl = chat }),
            NullLogger<AgentBuilderClient>.Instance);

    public static ClaimsPrincipal Principal(Guid? tid = null, Guid? userId = null) =>
        new(new ClaimsIdentity(new[]
        {
            new Claim("sub", (userId ?? UserId).ToString()),
            new Claim("tid", (tid ?? Tenant).ToString()),
            new Claim("iss", "Ezofis"),
        }, "test"));

    public static AgentBuilderController Controller(
        IAgentBuilderClient client,
        IAgentBuilderAuthorizer authorizer,
        AgentBuilderOptions? options = null,
        FakeTenant? tenant = null,
        IServiceProvider? services = null,
        Action<HttpContext>? configure = null)
    {
        var controller = new AgentBuilderController(
            client, authorizer, Microsoft.Extensions.Options.Options.Create(options ?? Opts()),
            tenant ?? new FakeTenant(), new FakeBlobs(), services ?? new ServiceCollection().BuildServiceProvider(),
            NullLogger<AgentBuilderController>.Instance);
        var http = new DefaultHttpContext { User = Principal() };
        configure?.Invoke(http);
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    public static int StatusOf(IActionResult result) => result switch
    {
        ObjectResult o => o.StatusCode ?? 200,
        ContentResult c => c.StatusCode ?? 200,
        StatusCodeResult s => s.StatusCode,
        _ => 200,
    };
}
