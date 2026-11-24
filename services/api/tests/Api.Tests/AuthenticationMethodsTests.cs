using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using SaaSApp.Api.Services;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

public class AuthenticationMethodsTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid UserId = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private static string[] Amr(IEnumerable<Claim> claims) => claims.Where(c => c.Type == "amr").Select(c => c.Value).ToArray();

    [Fact]
    public void APasswordOnlyLogin_CarriesPwd_AndNeverMfa()
    {
        var claims = EzofisAuthService.BuildClaims(UserId, "a@example.com", "A", "User", Tenant, AuthenticationMethods.PasswordOnly);

        Assert.Equal(new[] { "pwd" }, Amr(claims));
        Assert.False(AuthenticationMethods.HasSecondStep(new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))));
    }

    [Fact]
    public void ALoginFinishedWithTheSecondStep_CarriesPwdOtpMfa()
    {
        var claims = EzofisAuthService.BuildClaims(UserId, "a@example.com", "A", "User", Tenant, AuthenticationMethods.PasswordAndSecondStep);

        Assert.Equal(new[] { "pwd", "otp", "mfa" }, Amr(claims));
        Assert.True(AuthenticationMethods.HasSecondStep(new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))));
    }

    [Fact]
    public void OtherTokens_HaveNoAmrClaim_AndDoNotCountAsTwoStep()
    {
        var claims = EzofisAuthService.BuildClaims(UserId, "a@example.com", "A", "ExternalUser", Tenant);

        Assert.Empty(Amr(claims));
        Assert.False(AuthenticationMethods.HasSecondStep(new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))));
    }

    [Fact]
    public void TheClaim_SurvivesAJwtRoundTrip_AsOneClaimPerValue()
    {
        var claims = EzofisAuthService.BuildClaims(UserId, "a@example.com", "A", "User", Tenant, AuthenticationMethods.PasswordAndSecondStep);
        var written = new JwtSecurityTokenHandler().WriteToken(new JwtSecurityToken("Ezofis", "aud", claims));

        var read = new JwtSecurityTokenHandler().ReadJwtToken(written);

        Assert.Equal(new[] { "pwd", "otp", "mfa" }, Amr(read.Claims));
    }

    [Fact]
    public void StoredValues_RoundTrip_AndUnknownValuesAreDropped()
    {
        Assert.Equal("pwd,otp,mfa", AuthenticationMethods.Serialize(AuthenticationMethods.PasswordAndSecondStep));
        Assert.Null(AuthenticationMethods.Serialize(null));
        Assert.Empty(AuthenticationMethods.Parse(null));
        Assert.Equal(new[] { "pwd" }, AuthenticationMethods.Parse("pwd, admin ,pwd"));
        Assert.Equal(new[] { "pwd", "otp", "mfa" }, AuthenticationMethods.Parse("pwd,otp,mfa"));
    }
}
