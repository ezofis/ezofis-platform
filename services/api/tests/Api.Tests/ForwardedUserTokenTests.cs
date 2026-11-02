using SaaSApp.Api.Controllers;

namespace SaaSApp.Api.Tests;

public class ForwardedUserTokenTests
{
    [Theory]
    [InlineData("Bearer header-token", "body-token", "header-token")]     // the authenticated caller's header wins
    [InlineData("bearer header-token", null, "header-token")]              // prefix is case-insensitive
    [InlineData("  Bearer   header-token  ", "body-token", "header-token")]
    [InlineData("header-token", "body-token", "header-token")]             // no prefix
    [InlineData(null, "body-token", "body-token")]                         // a client that sends no header
    [InlineData("", "Bearer body-token", "body-token")]
    [InlineData("   ", "body-token", "body-token")]
    public void CallersOwnHeaderWins_BodyIsOnlyAFallback(string? header, string? body, string expected)
    {
        Assert.Equal(expected, RepositoryAssistantController.ForwardedUserToken(header, body));
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", "")]
    [InlineData("Bearer ", " ")]
    public void NothingToForward_IsNull(string? header, string? body)
    {
        Assert.Null(RepositoryAssistantController.ForwardedUserToken(header, body));
    }
}
