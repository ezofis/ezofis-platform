using System.Net;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public sealed class ImapMailboxClientTests
{
    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("10.0.0.4")]
    [InlineData("172.16.5.1")]
    [InlineData("192.168.1.10")]
    [InlineData("169.254.169.254")]
    [InlineData("100.64.0.1")]
    [InlineData("168.63.129.16")]
    [InlineData("0.0.0.0")]
    [InlineData("::1")]
    [InlineData("fe80::1")]
    [InlineData("fd00::1")]
    [InlineData("::ffff:10.0.0.1")]
    public void Refuses_addresses_inside_our_network(string address) =>
        Assert.False(ImapMailboxClient.IsPublicAddress(IPAddress.Parse(address)));

    [Theory]
    [InlineData("8.8.8.8")]
    [InlineData("93.184.215.14")]
    [InlineData("2606:4700:4700::1111")]
    public void Allows_public_addresses(string address) =>
        Assert.True(ImapMailboxClient.IsPublicAddress(IPAddress.Parse(address)));

    [Theory]
    [InlineData(993, true)]
    [InlineData(143, true)]
    [InlineData(80, false)]
    [InlineData(5432, false)]
    public void Allows_only_the_imap_ports(int port, bool allowed) =>
        Assert.Equal(allowed, ImapMailboxClient.IsAllowedPort(port));

    [Fact]
    public async Task Refuses_a_local_server_before_connecting()
    {
        var settings = new ImapSettings("127.0.0.1", 993, "ap@example.com", "not-a-real-password");

        var error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => ImapMailboxClient.TestAsync(settings, CancellationToken.None));

        Assert.Equal("This mail server address is not allowed.", error.Message);
    }

    [Fact]
    public void Message_ids_round_trip()
    {
        Assert.True(ImapMailboxClient.TryParseMessageId(ImapMailboxClient.MessageId(7, 42), out var validity, out var uid));
        Assert.Equal((7u, 42u), (validity, uid));
        Assert.False(ImapMailboxClient.TryParseMessageId("18f2a9c0d1e", out _, out _));
    }

    [Fact]
    public void Settings_round_trip_and_never_print_the_password()
    {
        var settings = new ImapSettings("imap.example.com", 993, "ap@example.com", "not-a-real-password");

        Assert.Equal(settings, ImapSettings.Parse(settings.ToConfigJson()));
        Assert.DoesNotContain("not-a-real-password", settings.ToString());
        Assert.Null(ImapSettings.Parse("""{"host":"imap.example.com"}"""));
    }
}
