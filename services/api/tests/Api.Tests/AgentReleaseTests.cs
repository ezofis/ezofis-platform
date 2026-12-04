using System.Security.Claims;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers.Admin;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Agent releases: the EZOFIS tenant's agent goes to every client tenant with Agent Builder, one at a time; a dry run writes nothing;
/// apply records the release first; one failing client does not stop the others; a new tenant gets the current releases at signup.
/// </summary>
public class AgentReleaseTests
{
    private static readonly Guid Source = Guid.Parse("11111111-1111-4111-8111-111111111111");
    private static readonly Guid ClientA = Guid.Parse("22222222-2222-4222-8222-222222222222");
    private static readonly Guid ClientB = Guid.Parse("33333333-3333-4333-8333-333333333333");
    private static readonly Guid NotAllowed = Guid.Parse("44444444-4444-4444-8444-444444444444");

    private sealed class Client : IAiGatewayAdminClient
    {
        public List<(HttpMethod Method, string Path, JsonNode? Body)> Sent { get; } = new();
        public Func<HttpMethod, string, AiGatewayReply> Answer { get; set; } = (_, _) => new AiGatewayReply(200, "{}");

        public Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken)
        {
            Sent.Add((method, pathAndQuery, jsonBody is null ? null : JsonNode.Parse(jsonBody)));
            return Task.FromResult(Answer(method, pathAndQuery));
        }

        public Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    private sealed class Tenants : IAgentReleaseTenants
    {
        public Task<IReadOnlyList<ReleaseCatalogTenant>> ListActiveAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ReleaseCatalogTenant>>(new List<ReleaseCatalogTenant>
            {
                new(Source, "EZOFIS", "admin@example.com"), new(ClientA, "Client A", "a@example.com"),
                new(ClientB, "Client B", "b@example.com", "sandbox"), new(NotAllowed, "Not allowed"),
            });
    }

    private static AgentBuilderOptions Options(string source = "11111111-1111-4111-8111-111111111111", bool enabled = true) => new()
    {
        Enabled = enabled,
        ReleaseSourceTenantId = source,
        TenantIds = { Source.ToString(), ClientA.ToString(), ClientB.ToString() },
    };

    private static AgentReleaseService Service(Client client, AgentBuilderOptions? options = null) =>
        new(client, new Tenants(), Microsoft.Extensions.Options.Options.Create(options ?? Options()), NullLogger<AgentReleaseService>.Instance,
            (_, _) => Task.CompletedTask);

    private static AgentReleaseRequest Request(bool apply, int? version = null, IReadOnlySet<Guid>? only = null) =>
        new("ap-invoice-2", "ap-invoice", "AP Invoice", version, apply, false, only);

    private static AiGatewayReply Installed(string action) => new(200, $$"""{"state":"missing","action":"{{action}}","issues":[],"warnings":[]}""");

    [Fact]
    public async Task WithoutASourceTenant_ReleasesAreOff()
    {
        var service = Service(new Client(), Options(source: ""));
        Assert.Null(service.SourceTenantId);
        var ex = await Assert.ThrowsAsync<AgentReleaseException>(() => service.RunAsync(Request(apply: false), "staff@example.com", default));
        Assert.Equal("release_source_not_set", ex.Code);
        var off = await Assert.ThrowsAsync<AgentReleaseException>(() => Service(new Client(), Options(enabled: false)).CurrentAsync(default));
        Assert.Equal(404, off.Status);
    }

    [Fact]
    public async Task ADryRun_AsksEveryAllowedClientButNotTheSource_AndRecordsNothing()
    {
        var client = new Client { Answer = (_, _) => Installed("would_create") };
        var run = await Service(client).RunAsync(Request(apply: false), "staff@example.com", default);

        Assert.DoesNotContain(client.Sent, s => s.Method == HttpMethod.Put);
        Assert.Equal(new[] { $"tenants/{ClientA}/agent-builder/releases/install", $"tenants/{ClientB}/agent-builder/releases/install" },
            client.Sent.Select(s => s.Path));
        var body = client.Sent[0].Body!;
        Assert.Equal(Source.ToString(), body["source_tenant_id"]!.GetValue<string>());
        Assert.Equal("ap-invoice", body["target_slug"]!.GetValue<string>());
        Assert.False(body["apply"]!.GetValue<bool>());
        Assert.Equal(2, run.Tenants);
        Assert.Equal(2, run.Actions["would_create"]);
        Assert.Equal(0, run.Failed);
    }

    [Fact]
    public async Task Apply_RecordsTheReleaseFirst_ThenInstallsThatVersion_AndOneFailureDoesNotStopTheRest()
    {
        var client = new Client
        {
            Answer = (method, path) => method == HttpMethod.Put
                ? new AiGatewayReply(200, """{"source_slug":"ap-invoice-2","target_slug":"ap-invoice","name":"AP Invoice","version":3}""")
                : path.Contains(ClientA.ToString()) ? new AiGatewayReply(503, """{"detail":"The tenant database is not available."}""") : Installed("updated"),
        };
        var run = await Service(client).RunAsync(Request(apply: true), "staff@example.com", default);

        Assert.Equal(HttpMethod.Put, client.Sent[0].Method);
        Assert.Equal($"tenants/{Source}/agent-builder/releases/current", client.Sent[0].Path);
        Assert.Equal("staff@example.com", client.Sent[0].Body!["released_by"]!.GetValue<string>());
        Assert.All(client.Sent.Skip(1), s => Assert.Equal(3, s.Body!["version"]!.GetValue<int>()));
        Assert.Equal(3, run.Version);
        Assert.Equal(1, run.Failed);
        Assert.Equal("The tenant database is not available.", run.Results.Single(r => r.TenantId == ClientA).Error);
        Assert.Equal("updated", run.Results.Single(r => r.TenantId == ClientB).Result!["action"]!.GetValue<string>());
    }

    [Fact]
    public async Task ARefusedRelease_StopsBeforeAnyClient()
    {
        var client = new Client { Answer = (_, _) => new AiGatewayReply(422, """{"error":"source_not_published","detail":"No published version."}""") };
        var ex = await Assert.ThrowsAsync<AgentReleaseException>(() => Service(client).RunAsync(Request(apply: true), "s", default));
        Assert.Equal("source_not_published", ex.Code);
        Assert.Single(client.Sent);
    }

    [Fact]
    public async Task OnlyTenantIds_LimitsTheRun_AndNamesUnknownIds()
    {
        var unknown = Guid.Parse("55555555-5555-4555-8555-555555555555");
        var client = new Client { Answer = (_, _) => Installed("would_update") };
        var run = await Service(client).RunAsync(Request(apply: false, version: 1, only: new HashSet<Guid> { ClientB, unknown }), "s", default);
        Assert.Equal(new[] { $"tenants/{ClientB}/agent-builder/releases/install" }, client.Sent.Select(s => s.Path));
        Assert.Equal(1, client.Sent[0].Body!["version"]!.GetValue<int>());
        Assert.Equal(new[] { unknown }, run.UnknownTenantIds);
    }

    [Fact]
    public async Task TheDescriptionClientsRead_GoesToTheReleaseRecordAndEveryClient()
    {
        var client = new Client
        {
            Answer = (method, _) => method == HttpMethod.Put
                ? new AiGatewayReply(200, """{"version":1}""")
                : Installed("updated"),
        };
        var request = Request(apply: true) with { Description = "Reads supplier invoices." };
        await Service(client).RunAsync(request, "s", default);
        Assert.All(client.Sent, s => Assert.Equal("Reads supplier invoices.", s.Body!["description"]!.GetValue<string>()));
    }

    [Fact]
    public async Task ANewTenant_GetsTheCurrentReleases()
    {
        var client = new Client
        {
            Answer = (method, path) => path.EndsWith("/releases/current")
                ? new AiGatewayReply(200, """{"releases":[{"source_slug":"ap-invoice-2","target_slug":"ap-invoice","name":"AP Invoice","version":2,"description":"Reads supplier invoices."}]}""")
                : Installed("created"),
        };
        await Service(client).InstallCurrentAsync(ClientA, default);
        Assert.Equal("Reads supplier invoices.", client.Sent.Single(s => s.Method == HttpMethod.Post).Body!["description"]!.GetValue<string>());
        var install = client.Sent.Single(s => s.Method == HttpMethod.Post);
        Assert.Equal($"tenants/{ClientA}/agent-builder/releases/install", install.Path);
        Assert.True(install.Body!["apply"]!.GetValue<bool>());
        Assert.Equal(2, install.Body!["version"]!.GetValue<int>());
        Assert.Equal("signup", install.Body!["released_by"]!.GetValue<string>());
    }

    [Fact]
    public async Task SignupInstall_SkipsTheSourceAndTenantsWithoutAgentBuilder_AndRetriesWhenTheAgentsServiceFails()
    {
        var quiet = new Client();
        await Service(quiet).InstallCurrentAsync(Source, default);
        await Service(quiet).InstallCurrentAsync(NotAllowed, default);
        await Service(quiet, Options(source: "")).InstallCurrentAsync(ClientA, default);
        Assert.Empty(quiet.Sent);

        var failing = new Client
        {
            Answer = (method, path) => path.EndsWith("/releases/current")
                ? new AiGatewayReply(200, """{"releases":[{"source_slug":"ap-invoice-2","target_slug":"ap-invoice","version":2}]}""")
                : new AiGatewayReply(502, "{}"),
        };
        await Assert.ThrowsAsync<InvalidOperationException>(() => Service(failing).InstallCurrentAsync(ClientA, default));
    }

    [Fact]
    public async Task Status_ListsEachClientsReleasedAgents()
    {
        var client = new Client
        {
            Answer = (_, path) => path.Contains(ClientA.ToString())
                ? new AiGatewayReply(200, """{"agents":[{"slug":"ap-invoice","published_version":2}]}""")
                : new AiGatewayReply(503, """{"detail":"busy"}"""),
        };
        var status = await Service(client).StatusAsync(default);
        Assert.Equal(new[] { ClientA, ClientB }, status.Select(s => s.TenantId));
        Assert.Equal("ap-invoice", status[0].Agents![0]!["slug"]!.GetValue<string>());
        Assert.Equal("busy", status[1].Error);
    }

    [Fact]
    public async Task Tenants_ListsEveryActiveTenant_MarkingTheSourceAndWhoCanReceive()
    {
        var tenants = await Service(new Client()).TenantsAsync(default);
        Assert.Equal(new[] { "EZOFIS", "Client A", "Client B", "Not allowed" }, tenants.Select(t => t.Name));
        Assert.True(tenants.Single(t => t.Id == Source).IsSource);
        Assert.False(tenants.Single(t => t.Id == Source).CanReceive);
        Assert.True(tenants.Single(t => t.Id == ClientA).CanReceive);
        Assert.False(tenants.Single(t => t.Id == NotAllowed).CanReceive);
        Assert.Equal(("a@example.com", "live"), (tenants.Single(t => t.Id == ClientA).Email, tenants.Single(t => t.Id == ClientA).Environment));
        Assert.Equal("sandbox", tenants.Single(t => t.Id == ClientB).Environment);

        var off = await Service(new Client(), Options(source: "")).TenantsAsync(default);  // releases off: still listed, to find the EZOFIS tenant
        Assert.Equal(4, off.Count);
        Assert.DoesNotContain(off, t => t.IsSource);
    }

    [Fact]
    public async Task Controller_WithoutASource_SaysReleasesAreOff_InsteadOfAnError()
    {
        var client = new Client();
        var controller = new AgentReleasesController(Service(client, Options(source: "")));
        var ok = Assert.IsType<OkObjectResult>(await controller.Current(default));
        var json = System.Text.Json.JsonSerializer.SerializeToNode(ok.Value)!;
        Assert.Null(json["sourceTenantId"]);
        Assert.Empty(json["releases"]!.AsArray());
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task Controller_ChecksTheBody_AndAnswersAReleaseErrorWithItsCode()
    {
        var controller = new AgentReleasesController(Service(new Client(), Options(source: "")))
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", "staff-1") }, "test")) } },
        };
        Assert.IsType<BadRequestObjectResult>(await controller.Run(new AgentReleaseRunBody("", "ap-invoice"), default));
        Assert.IsType<BadRequestObjectResult>(await controller.Run(new AgentReleaseRunBody("a", "b", OnlyTenantIds: "nope"), default));
        Assert.IsType<BadRequestObjectResult>(await controller.Run(new AgentReleaseRunBody("a", "b", Version: 0), default));
        var refused = Assert.IsType<ObjectResult>(await controller.Run(new AgentReleaseRunBody("ap-invoice-2", "ap-invoice"), default));
        Assert.Equal(409, refused.StatusCode);
    }
}
