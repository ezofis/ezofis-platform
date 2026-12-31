using SaaSApp.Workflow.Application.Connectors;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class UserMailboxTests
{
    private static readonly Guid User = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private static string Workflow(string settings) =>
        "{\"blocks\":[{\"type\":\"START\",\"settings\":" + settings + "}]}";

    [Theory]
    [InlineData("{\"mailboxAccess\":\"all\"}", true)]
    [InlineData("{\"mailboxAccess\":\"selected\",\"users\":[{\"id\":\"11111111-1111-1111-1111-111111111111\",\"name\":\"A\"}]}", true)]
    [InlineData("{\"mailboxAccess\":\"selected\",\"users\":[\"22222222-2222-2222-2222-222222222222\"]}", false)]
    [InlineData("{\"mailboxAccess\":\"off\",\"users\":[\"11111111-1111-1111-1111-111111111111\"]}", false)]
    [InlineData("{}", false)]
    public void OnlyTheUsersTheStartStepNamesMayConnect(string settings, bool allowed) =>
        Assert.Equal(allowed, UserMailbox.Allows(Workflow(settings), User));

    [Fact]
    public void NoWorkflowOrUserMeansNo()
    {
        Assert.False(UserMailbox.Allows(null, User));
        Assert.False(UserMailbox.Allows("not json", User));
        Assert.False(UserMailbox.Allows(Workflow("{\"mailboxAccess\":\"all\"}"), Guid.Empty));
    }

    [Theory]
    [InlineData("{\"oauthSource\":\"EmailIntake\",\"privateToOwner\":true}", true)]
    [InlineData("{\"oauthSource\":\"EmailIntake\"}", false)]
    [InlineData(null, false)]
    public void PrivateMailboxIsMarkedOnTheConnector(string? configJson, bool isPrivate) =>
        Assert.Equal(isPrivate, UserMailbox.IsPrivate(configJson));
}
