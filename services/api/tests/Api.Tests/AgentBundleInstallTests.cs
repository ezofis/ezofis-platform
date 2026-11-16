using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers.Admin;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

/// <summary>Staff console: install an agent bundle for one customer: flag and id checks, the dry run is the default, the agents' answer gets the series part added.</summary>
public class AgentBundleInstallTests
{
    private static readonly Guid Tenant = Guid.Parse("b843b988-00ec-44e3-aca2-b8470133ef63");
    private const string AgentsAnswer = """{"bundle":"ftl-quote","apply":false,"agent":{"state":"missing"},"resources":[],"number_series":[{"name":"EST","format":"{name}-{n:000000}","reset":"none"}],"warnings":[],"issues":[]}""";

    private sealed class Client : IAiGatewayAdminClient
    {
        public List<(string Path, string Body, int Timeout)> Sent { get; } = new();
        public AiGatewayReply Reply { get; set; } = new(200, AgentsAnswer);
        public Task<AiGatewayReply> SendAsync(HttpMethod method, string pathAndQuery, string? jsonBody, CancellationToken cancellationToken) => throw new NotSupportedException();

        public Task<AiGatewayReply> SendContentAsync(HttpMethod method, string pathAndQuery, HttpContent content, int timeoutSeconds, CancellationToken cancellationToken)
        {
            Sent.Add((pathAndQuery, content.ReadAsStringAsync(cancellationToken).Result, timeoutSeconds));
            return Task.FromResult(Reply);
        }
    }

    private sealed class Series : IAgentSeriesSetup
    {
        public List<(Guid Tenant, AgentSeriesWanted Wanted, bool Apply, long? Highest)> Calls { get; } = new();
        public Exception? Throws { get; set; }

        public Task<JsonObject> RunAsync(Guid tenantId, AgentSeriesWanted wanted, bool apply, long? highestOverride, CancellationToken cancellationToken)
        {
            Calls.Add((tenantId, wanted, apply, highestOverride));
            if (Throws is not null) throw Throws;
            return Task.FromResult(new JsonObject { ["name"] = wanted.Name, ["state"] = apply ? "exists" : "missing", ["start_at"] = (highestOverride ?? 0) + 1 });
        }
    }

    private static AiGatewayController Controller(Client client, Series? series = null, AgentBuilderOptions? options = null)
    {
        var controller = new AiGatewayController(client, NullLogger<AiGatewayController>.Instance,
            Microsoft.Extensions.Options.Options.Create(options ?? new AgentBuilderOptions { Enabled = true }), series);
        controller.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("sub", "staff-1") }, "test")) } };
        return controller;
    }

    private static JsonElement Body(string json) => JsonDocument.Parse(json).RootElement.Clone();
    private static int Status(IActionResult r) => ((IStatusCodeActionResult)r).StatusCode ?? 200;
    private static JsonObject Json(IActionResult r) => JsonNode.Parse(((ContentResult)r).Content!)!.AsObject();

    [Fact]
    public async Task WithTheFlagOffOrOutsideTheAllowList_TheRouteDoesNotExist()
    {
        var client = new Client();
        Assert.Equal(404, Status(await Controller(client, options: new AgentBuilderOptions { Enabled = false }).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("{}"), default)));
        Assert.Equal(404, Status(await Controller(client, options: new AgentBuilderOptions { Enabled = true, TenantIds = new List<string> { Guid.NewGuid().ToString() } }).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("{}"), default)));
        Assert.Empty(client.Sent);
    }

    [Theory]
    [InlineData("../x", "ftl-quote")]
    [InlineData("a b", "ftl-quote")]
    [InlineData("b843b988-00ec-44e3-aca2-b8470133ef63", "../x")]
    [InlineData("b843b988-00ec-44e3-aca2-b8470133ef63", "a/b")]
    public async Task UnsafeIds_AreRefusedBeforeAnyCall(string tenant, string bundle)
    {
        var client = new Client();
        Assert.Equal(400, Status(await Controller(client).InstallAgentBundle(tenant, bundle, Body("{}"), default)));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task ABodyThatIsNotAnObject_OrHasABadNumber_IsRefused()
    {
        var client = new Client();
        Assert.Equal(400, Status(await Controller(client).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("[]"), default)));
        Assert.Equal(400, Status(await Controller(client).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("""{"highestNumbers":{"EST":"abc"}}"""), default)));
        Assert.Equal(400, Status(await Controller(client).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("""{"highestNumbers":{"EST":-1}}"""), default)));
        Assert.Empty(client.Sent);
    }

    [Fact]
    public async Task NothingSaid_IsADryRun_ThatChangesNothing_AndAddsTheSeriesAnswer()
    {
        var client = new Client();
        var series = new Series();
        var result = await Controller(client, series).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("{}"), default);
        Assert.Equal(200, Status(result));
        var sent = client.Sent.Single();
        Assert.Equal($"tenants/{Tenant}/agent-builder/bundles/ftl-quote/install", sent.Path);
        Assert.Equal(240, sent.Timeout);
        Assert.False(JsonDocument.Parse(sent.Body).RootElement.GetProperty("apply").GetBoolean());
        Assert.False(JsonDocument.Parse(sent.Body).RootElement.GetProperty("overwrite_tenant_edits").GetBoolean());
        var call = series.Calls.Single();
        Assert.False(call.Apply);
        Assert.Equal((Tenant, "EST", "{name}-{n:000000}", "none"), (call.Tenant, call.Wanted.Name, call.Wanted.Format, call.Wanted.Reset));
        var body = Json(result);
        Assert.Equal("missing", body["number_series"]![0]!["state"]!.GetValue<string>());
        Assert.Equal("missing", body["agent"]!["state"]!.GetValue<string>()); // the agents' answer is passed on
    }

    [Fact]
    public async Task Apply_PassesTheFlags_AndTheOperatorsHighestNumber()
    {
        var client = new Client();
        var series = new Series();
        var result = await Controller(client, series).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("""{"apply":true,"overwriteTenantEdits":true,"highestNumbers":{"est":261083}}"""), default);
        Assert.Equal(200, Status(result));
        var sent = JsonDocument.Parse(client.Sent.Single().Body).RootElement;
        Assert.True(sent.GetProperty("apply").GetBoolean());
        Assert.True(sent.GetProperty("overwrite_tenant_edits").GetBoolean());
        var call = series.Calls.Single();
        Assert.True(call.Apply);
        Assert.Equal(261083, call.Highest); // names match without regard to case
        Assert.Equal(261084, Json(result)["number_series"]![0]!["start_at"]!.GetValue<long>());
    }

    [Fact]
    public async Task AnAgentsError_IsPassedOn_AndNoSeriesIsTouched()
    {
        var client = new Client { Reply = new AiGatewayReply(502, "") };
        var series = new Series();
        Assert.Equal(502, Status(await Controller(client, series).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("""{"apply":true}"""), default)));
        Assert.Empty(series.Calls);
    }

    [Fact]
    public async Task ASeriesThatCannotBeRead_IsReportedAsAnError_AndTheRestOfTheAnswerStays()
    {
        var series = new Series { Throws = new InvalidOperationException("Tenant connection string not resolved.") };
        var result = await Controller(new Client(), series).InstallAgentBundle(Tenant.ToString(), "ftl-quote", Body("{}"), default);
        Assert.Equal(200, Status(result));
        var item = Json(result)["number_series"]![0]!;
        Assert.Equal("error", item["state"]!.GetValue<string>());
        Assert.DoesNotContain("connection string", item.ToJsonString(), StringComparison.OrdinalIgnoreCase); // no internals in the answer
    }

    [Fact]
    public async Task AMissingTenantDatabase_IsReportedWithoutThrowing()
    {
        var resolver = new NoDatabase();
        var result = await new AgentSeriesSetup(resolver).RunAsync(Tenant, new AgentSeriesWanted("EST", "{name}-{n:000000}", "none"), apply: true, null, default);
        Assert.Equal("tenant_database_unavailable", result["state"]!.GetValue<string>());
    }

    private sealed class NoDatabase : ITenantConnectionStringResolver
    {
        public Task<string?> GetConnectionStringAsync(Guid tenantId, CancellationToken cancellationToken = default) => Task.FromResult<string?>(null);
    }
}
