using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.IdentityModel.Tokens;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Infrastructure;

namespace SaaSApp.Api.Tests;

public class ServiceTokenIssuerTests
{
    private const string Key = "test-only-signing-key-0123456789-abcdefghij";
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid ServiceUser = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid Actor = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private static ServiceTokenIssuer NewIssuer(string? key = Key, int minutes = 60)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["EzofisAuth:SigningKey"] = key,
                ["EzofisAuth:Issuer"] = "Ezofis",
                ["EzofisAuth:Audience"] = "Ezofis"
            })
            .Build();
        return new ServiceTokenIssuer(config, Microsoft.Extensions.Options.Options.Create(new ServiceAuthOptions { TokenMinutes = minutes }));
    }

    // Same rules the API's sign-in scheme applies to user tokens (Program.cs).
    private static ClaimsPrincipal Validate(string token, string key = Key) =>
        new JwtSecurityTokenHandler { MapInboundClaims = false }.ValidateToken(token, new TokenValidationParameters
        {
            ValidateIssuer = true, ValidIssuer = "Ezofis",
            ValidateAudience = true, ValidAudience = "Ezofis",
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(key)),
            RoleClaimType = "role"
        }, out _);

    [Fact]
    public void Issue_TokenIsAcceptedByTheUserSignInRules_AndCarriesServiceClaims()
    {
        var token = NewIssuer().Issue(Tenant, ServiceUser, "pilot@ezofis.com", Actor, new[] { "agents.read", "agents.write" });

        var principal = Validate(token.AccessToken);

        Assert.Equal("agents", principal.FindFirst("svc")?.Value);
        Assert.Equal(Tenant.ToString(), principal.FindFirst("tid")?.Value);
        Assert.Equal(ServiceUser.ToString(), principal.FindFirst("sub")?.Value);
        Assert.Equal(Actor.ToString(), principal.FindFirst("act")?.Value);
        Assert.Equal("agents.read agents.write", principal.FindFirst("scope")?.Value);
        Assert.Equal("Business User", principal.FindFirst("role")?.Value);
        Assert.False(string.IsNullOrWhiteSpace(principal.FindFirst("jti")?.Value));
    }

    [Fact]
    public void Issue_WithoutActingUserOrScopes_OmitsThoseClaims()
    {
        var principal = Validate(NewIssuer().Issue(Tenant, ServiceUser, "pilot@ezofis.com").AccessToken);

        Assert.Null(principal.FindFirst("act"));
        Assert.Null(principal.FindFirst("scope"));
    }

    [Fact]
    public void Issue_TokenSignedWithOneKey_IsRejectedUnderAnother()
    {
        var token = NewIssuer().Issue(Tenant, ServiceUser, "pilot@ezofis.com");

        Assert.Throws<SecurityTokenSignatureKeyNotFoundException>(() =>
            Validate(token.AccessToken, "a-completely-different-key-0123456789-abcdef"));
    }

    [Theory]
    [InlineData(1, 5 * 60)]            // too short: raised to the 5-minute floor
    [InlineData(60, 60 * 60)]          // normal
    [InlineData(99999, 24 * 60 * 60)]  // too long: capped at one day, never longer
    public void Issue_Lifetime_IsClamped(int configuredMinutes, int expectedSeconds)
    {
        var token = NewIssuer(minutes: configuredMinutes).Issue(Tenant, ServiceUser, "pilot@ezofis.com");

        Assert.Equal(expectedSeconds, token.ExpiresInSeconds);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("too-short")]
    public void Issue_WithMissingOrShortSigningKey_Throws(string? key)
    {
        Assert.Throws<InvalidOperationException>(() => NewIssuer(key).Issue(Tenant, ServiceUser, "pilot@ezofis.com"));
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("ServiceToken", true)]
    [InlineData("servicetoken", true)]
    [InlineData("Pilot", false)]
    [InlineData(" pilot ", false)]
    public void ServiceAuthOptions_Mode_SelectsServiceTokensUnlessPilot(string? mode, bool expected)
    {
        var options = mode is null ? new ServiceAuthOptions() : new ServiceAuthOptions { Mode = mode };

        Assert.Equal(expected, options.UseServiceTokens);
    }

    private static CurrentUserProvider ProviderFor(params Claim[] claims)
    {
        var context = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(claims, authenticationType: "test"))
        };
        return new CurrentUserProvider(new HttpContextAccessor { HttpContext = context });
    }

    [Fact]
    public void CurrentUserProvider_ServiceToken_IsServiceAgent()
    {
        Assert.True(ProviderFor(new Claim("sub", ServiceUser.ToString()), new Claim("svc", "agents")).IsServiceAgent);
    }

    [Theory]
    [InlineData("other")]
    [InlineData("AGENTS")]   // exact match only
    [InlineData("")]
    public void CurrentUserProvider_OtherSvcValue_IsNotServiceAgent(string value)
    {
        Assert.False(ProviderFor(new Claim("sub", ServiceUser.ToString()), new Claim("svc", value)).IsServiceAgent);
    }

    [Fact]
    public void CurrentUserProvider_OrdinaryUser_IsNotServiceAgent_EvenWithPilotEmail()
    {
        // The pilot email alone no longer marks a caller as the AI service.
        Assert.False(ProviderFor(new Claim("sub", Actor.ToString()), new Claim("email", "pilot@ezofis.com")).IsServiceAgent);
    }

    [Fact]
    public void CurrentUserProvider_NoHttpContext_IsNotServiceAgent()
    {
        Assert.False(new CurrentUserProvider(new HttpContextAccessor()).IsServiceAgent);
    }
}
