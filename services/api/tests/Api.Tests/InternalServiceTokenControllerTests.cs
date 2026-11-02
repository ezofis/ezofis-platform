using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;

namespace SaaSApp.Api.Tests;

public class InternalServiceTokenControllerTests
{
    private const string Key = "unit-test-internal-key-not-a-real-secret";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private sealed class FakeProvider : IServiceAuthTokenProvider
    {
        public bool Throw { get; set; }
        public ApAgentPilotAuth? Result { get; set; } =
            new(Guid.NewGuid(), "pilot@ezofis.com", "signed.jwt.value", 3600);
        public int Calls { get; private set; }

        public Task<ApAgentPilotAuth?> IssueForTenantAsync(Guid tenantId, CancellationToken cancellationToken = default)
        {
            Calls++;
            if (Throw)
                throw new InvalidOperationException("database is down: Host=secret-host Password=hunter2");
            return Task.FromResult(Result);
        }
    }

    private static InternalServiceTokenController NewController(
        FakeProvider provider, string configuredKey = Key, string mode = ServiceAuthOptions.ModeServiceToken,
        string? presentedKey = Key)
    {
        var options = Microsoft.Extensions.Options.Options.Create(new ServiceAuthOptions { InternalKey = configuredKey, Mode = mode });
        var controller = new InternalServiceTokenController(options, provider, NullLogger<InternalServiceTokenController>.Instance);
        var http = new DefaultHttpContext();
        if (presentedKey is not null)
            http.Request.Headers[InternalServiceTokenController.KeyHeader] = presentedKey;
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    private static InternalServiceTokenController.ServiceTokenRequest Req(Guid? tenant = null) => new(tenant ?? Tenant);

    [Fact]
    public async Task CorrectKey_IssuesTokenForTheTenant()
    {
        var provider = new FakeProvider();
        var result = await NewController(provider).Issue(Req(), CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        var body = Assert.IsType<InternalServiceTokenController.ServiceTokenResponse>(ok.Value);
        Assert.Equal("signed.jwt.value", body.AccessToken);
        Assert.Equal("Bearer", body.TokenType);
        Assert.Equal(3600, body.ExpiresInSeconds);
        Assert.Equal(1, provider.Calls);
    }

    [Fact]
    public async Task NoKeyConfigured_IsSwitchedOff_AndNeverIssues()
    {
        var provider = new FakeProvider();
        var result = await NewController(provider, configuredKey: "").Issue(Req(), CancellationToken.None);

        Assert.IsType<NotFoundResult>(result);
        Assert.Equal(0, provider.Calls);
    }

    [Fact]
    public async Task PilotMode_IsSwitchedOff_EvenWithAKey()
    {
        var provider = new FakeProvider();
        var result = await NewController(provider, mode: ServiceAuthOptions.ModePilot).Issue(Req(), CancellationToken.None);

        Assert.IsType<NotFoundResult>(result);
        Assert.Equal(0, provider.Calls);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("wrong-key")]
    [InlineData("unit-test-internal-key-not-a-real-secre")]   // a prefix of the real key
    [InlineData("UNIT-TEST-INTERNAL-KEY-NOT-A-REAL-SECRET")]   // case matters
    public async Task MissingOrWrongKey_IsRejected_AndNeverIssues(string? presented)
    {
        var provider = new FakeProvider();
        var result = await NewController(provider, presentedKey: presented).Issue(Req(), CancellationToken.None);

        Assert.IsType<UnauthorizedObjectResult>(result);
        Assert.Equal(0, provider.Calls);
    }

    [Fact]
    public async Task EmptyTenant_IsABadRequest()
    {
        var provider = new FakeProvider();
        var result = await NewController(provider).Issue(Req(Guid.Empty), CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal(0, provider.Calls);
    }

    [Fact]
    public async Task ProviderReturnsNothing_Is503()
    {
        var provider = new FakeProvider { Result = null };
        var result = await NewController(provider).Issue(Req(), CancellationToken.None);

        var status = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, status.StatusCode);
    }

    [Fact]
    public async Task ProviderThrows_Is503_AndLeaksNothingAboutTheCause()
    {
        var provider = new FakeProvider { Throw = true };
        var result = await NewController(provider).Issue(Req(), CancellationToken.None);

        var status = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, status.StatusCode);
        Assert.DoesNotContain("hunter2", System.Text.Json.JsonSerializer.Serialize(status.Value));
        Assert.DoesNotContain("secret-host", System.Text.Json.JsonSerializer.Serialize(status.Value));
    }

    [Theory]
    [InlineData("a", "a", true)]
    [InlineData("a", "b", false)]
    [InlineData("", "a", false)]
    [InlineData(null, "a", false)]
    public void KeyMatches_ComparesExactly(string? presented, string expected, bool match)
    {
        Assert.Equal(match, InternalServiceTokenController.KeyMatches(presented, expected));
    }
}
