using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.Api.Services.Licensing;
using SaaSApp.Security;
using Xunit;
using static SaaSApp.Api.Tests.AgentBuilderTestSupport;

namespace SaaSApp.Api.Tests;

public sealed class AgentBuilderModelsTests
{
    private sealed class Plan(bool included) : IOwnModelsPlan
    {
        public Task<bool> IsIncludedAsync(Guid tenantId, CancellationToken cancellationToken) => Task.FromResult(included);
    }

    private static AgentBuilderModelsController Controller(RecordingClient client, FakeTenant? tenant = null, AgentBuilderOptions? options = null, bool enterprise = true)
    {
        var controller = new AgentBuilderModelsController(
            client, Microsoft.Extensions.Options.Options.Create(options ?? Opts()), tenant ?? new FakeTenant(), new Plan(enterprise),
            NullLogger<AgentBuilderModelsController>.Instance);
        controller.ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = Principal() } };
        return controller;
    }

    [Fact]
    public void OnlyTenantAdminsMayCallIt() =>
        Assert.Equal(AuthorizationPolicies.Admin, typeof(AgentBuilderModelsController).GetCustomAttribute<AuthorizeAttribute>()!.Policy);

    [Fact]
    public async Task Create_IsSentForTheTokensTenant_AsTenantAdmin_WithTheBodyUnchanged()
    {
        var client = new RecordingClient();
        using var body = JsonDocument.Parse("""{"label":"Our GPT","api_key":"test-key-123456"}""");

        await Controller(client).Create(body.RootElement, CancellationToken.None);

        var call = Assert.Single(client.Calls);
        Assert.Equal(Tenant, call.Caller.TenantId);
        Assert.Equal("tenant_admin", AgentBuilderClient.RoleHeader(call.Caller));
        Assert.Equal("byo-models", call.Path);
        Assert.Equal(body.RootElement.GetRawText(), call.Body);
    }

    [Fact]
    public async Task AnotherSelectedTenant_IsRefused_AndNothingIsCalled()
    {
        var client = new RecordingClient();

        var result = await Controller(client, new FakeTenant { Id = Guid.NewGuid() }).List(CancellationToken.None);

        Assert.Equal(403, StatusOf(result));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task WithoutEnterprise_IsRefused_AndNothingIsCalled()
    {
        var client = new RecordingClient();

        var result = await Controller(client, enterprise: false).List(CancellationToken.None);

        Assert.Equal(403, StatusOf(result));
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task FeatureOff_IsNotFound_AndNothingIsCalled()
    {
        var client = new RecordingClient();

        var result = await Controller(client, options: Opts(enabled: false)).Delete(Guid.NewGuid(), CancellationToken.None);

        Assert.Equal(404, StatusOf(result));
        Assert.Empty(client.Calls);
    }
}
