using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Primitives;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers.Admin;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

/// <summary>Staff console > Tenants and models > Agent Builder setup: the two staff routes that proxy to the agents (flag, input checks, what is sent).</summary>
public class AgentBuilderStaffSetupTests
{
    private static readonly Guid Tenant = Guid.Parse("b843b988-00ec-44e3-aca2-b8470133ef63");

    private sealed class Client : IAiGatewayAdminClient
    {
        public List<(HttpMethod Method, string Path, string? Body)> Json { get; } = new();
        public List<(string Path, Dictionary<string, string> Parts, int Timeout)> Uploads { get; } = new();
        public AiGatewayReply Reply { get; set; } = new(200, "{\"installed\":[],\"skipped\":[]}");

        public Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken)
        {
            Json.Add((method, pathAndQuery, jsonBody));
            return Task.FromResult(Reply);
        }

        public Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken)
        {
            // The controller disposes the content after the call, so read the parts now (file parts as their size, form fields as text).
            var parts = new Dictionary<string, string>();
            foreach (var part in (MultipartFormDataContent)content)
            {
                var name = part.Headers.ContentDisposition!.Name!.Trim('"');
                parts[name] = part.Headers.ContentDisposition.FileName is null ? part.ReadAsStringAsync().Result : "(file)";
            }
            Uploads.Add((pathAndQuery, parts, timeoutSeconds));
            return Task.FromResult(Reply);
        }
    }

    private static AiGatewayController Controller(Client client, AgentBuilderOptions? options = null, IFormCollection? form = null)
    {
        var controller = new AiGatewayController(client, NullLogger<AiGatewayController>.Instance,
            Microsoft.Extensions.Options.Options.Create(options ?? new AgentBuilderOptions { Enabled = true }));
        var http = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", "staff-1") }, "test")) };
        if (form != null)
        {
            http.Request.ContentType = "multipart/form-data; boundary=x";
            http.Request.Form = form;
        }
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    private static int Status(IActionResult result) => ((IStatusCodeActionResult)result).StatusCode ?? 200;

    private static IFormCollection Form(Dictionary<string, string>? fields = null, params (string Field, int Size)[] files)
    {
        var list = new FormFileCollection();
        foreach (var (field, size) in files)
            list.Add(new FormFile(new MemoryStream(new byte[Math.Min(size, 16)]), 0, size, field, field + ".xlsx"));
        return new FormCollection((fields ?? new()).ToDictionary(kv => kv.Key, kv => new StringValues(kv.Value)), list);
    }

    [Fact]
    public async Task WithTheFlagOff_BothRoutesDoNotExist_AndNothingIsSent()
    {
        var client = new Client();
        var off = new AgentBuilderOptions { Enabled = false };
        Assert.Equal(404, Status(await Controller(client, off).InstallStarterAgents(Tenant.ToString(), default)));
        Assert.Equal(404, Status(await Controller(client, off, Form(null, ("rulebook", 5))).ImportFtl(Tenant.ToString(), default)));
        Assert.Empty(client.Json);
        Assert.Empty(client.Uploads);
    }

    [Fact]
    public async Task ATenantOutsideTheAllowList_DoesNotExistEither()
    {
        var client = new Client();
        var options = new AgentBuilderOptions { Enabled = true, TenantIds = new List<string> { Guid.NewGuid().ToString() } };
        Assert.Equal(404, Status(await Controller(client, options).InstallStarterAgents(Tenant.ToString(), default)));
        Assert.Empty(client.Json);
    }

    [Fact]
    public async Task Install_PostsToTheAgentsInstallRoute_ForTheChosenCustomer()
    {
        var client = new Client();
        var result = await Controller(client).InstallStarterAgents(Tenant.ToString(), default);
        Assert.Equal(200, Status(result));
        var sent = client.Json.Single();
        Assert.Equal(HttpMethod.Post, sent.Method);
        Assert.Equal($"tenants/{Tenant}/agent-builder/starter-agents/install", sent.Path);
    }

    private static System.Text.Json.JsonElement Body(string text) => System.Text.Json.JsonDocument.Parse(text).RootElement.Clone();

    [Fact]
    public async Task AgentModels_AreReadAndSet_ForTheChosenCustomer()
    {
        var client = new Client();
        var controller = Controller(client);
        Assert.Equal(200, Status(await controller.AgentModels(Tenant.ToString(), default)));
        Assert.Equal(200, Status(await controller.SetAgentBuilderAgentModel(Tenant.ToString(), "ap-invoice", Body("{\"model_id\":null}"), default)));
        Assert.Equal(200, Status(await controller.SetAllowedAgentModels(Tenant.ToString(), Body("{\"model_ids\":[]}"), default)));
        Assert.Equal(new (HttpMethod, string, string?)[]
        {
            (HttpMethod.Get, $"tenants/{Tenant}/agent-builder/agent-models", null),
            (HttpMethod.Put, $"tenants/{Tenant}/agent-builder/agent-models/ap-invoice", "{\"model_id\":null}"),
            (HttpMethod.Put, $"tenants/{Tenant}/agent-builder/allowed-models", "{\"model_ids\":[]}"),
        }, client.Json);
    }

    [Fact]
    public async Task AgentModels_BadInputOrFlagOff_SendsNothing()
    {
        var client = new Client();
        var on = Controller(client);
        Assert.Equal(400, Status(await on.AgentModels("a/b", default)));
        Assert.Equal(400, Status(await on.SetAgentBuilderAgentModel("a/b", "ap-invoice", Body("{}"), default)));
        Assert.Equal(400, Status(await on.SetAgentBuilderAgentModel(Tenant.ToString(), "../x", Body("{}"), default)));
        Assert.Equal(400, Status(await on.SetAllowedAgentModels(Tenant.ToString(), Body("[]"), default)));
        var off = Controller(client, new AgentBuilderOptions { Enabled = false });
        Assert.Equal(404, Status(await off.AgentModels(Tenant.ToString(), default)));
        Assert.Equal(404, Status(await off.SetAgentBuilderAgentModel(Tenant.ToString(), "ap-invoice", Body("{}"), default)));
        Assert.Equal(404, Status(await off.SetAllowedAgentModels(Tenant.ToString(), Body("{}"), default)));
        Assert.Empty(client.Json);
    }

    [Theory]
    [InlineData("../etc")]
    [InlineData("a b")]
    [InlineData("a/b")]
    public async Task AnUnsafeCustomerId_IsRefusedBeforeAnyCall(string tenant)
    {
        var client = new Client();
        Assert.Equal(400, Status(await Controller(client).InstallStarterAgents(tenant, default)));
        Assert.Equal(400, Status(await Controller(client, form: Form(null, ("rulebook", 5))).ImportFtl(tenant, default)));
        Assert.Empty(client.Json);
        Assert.Empty(client.Uploads);
    }

    [Fact]
    public async Task Import_SendsTheFilesWithTheirFieldNames_AndALongTimeLimit()
    {
        var client = new Client();
        var result = await Controller(client, form: Form(new() { ["embedder"] = "none", ["publish"] = "false" }, ("rulebook", 10), ("price_book", 10))).ImportFtl(Tenant.ToString(), default);
        Assert.Equal(200, Status(result));
        var sent = client.Uploads.Single();
        Assert.Equal($"tenants/{Tenant}/agent-builder/ftl-import", sent.Path);
        Assert.Equal(240, sent.Timeout);
        Assert.Equal(new[] { "rulebook", "price_book", "embedder", "publish" }, sent.Parts.Keys);
        Assert.Equal("none", sent.Parts["embedder"]);
        Assert.Equal("false", sent.Parts["publish"]);
    }

    [Fact]
    public async Task Import_AnUnknownEmbedderBecomesTheDefault_AndNoFileIsRefused()
    {
        var client = new Client();
        await Controller(client, form: Form(new() { ["embedder"] = "evil" }, ("overrides", 10))).ImportFtl(Tenant.ToString(), default);
        Assert.Equal("configured", client.Uploads.Single().Parts["embedder"]);

        var none = new Client();
        Assert.Equal(400, Status(await Controller(none, form: Form()).ImportFtl(Tenant.ToString(), default)));
        Assert.Empty(none.Uploads);
    }

    [Fact]
    public async Task Import_AFileOverTheCapIsRefused_AndNeverSent()
    {
        var client = new Client();
        var result = await Controller(client, form: Form(null, ("rulebook", AiGatewayController.MaxImportFileBytes + 1))).ImportFtl(Tenant.ToString(), default);
        Assert.Equal(413, Status(result));
        Assert.Empty(client.Uploads);
    }

    [Fact]
    public async Task AgentsErrors_AreTheSameGenericBadGateway_AsTheOtherStaffRoutes()
    {
        var client = new Client { Reply = new(502, string.Empty) };
        Assert.Equal(502, Status(await Controller(client).InstallStarterAgents(Tenant.ToString(), default)));
    }
}
