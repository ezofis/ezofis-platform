using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

public sealed class RepositoryAgentFileLinksTests
{
    // Keys are generated per test run (no key-looking literals for the secret scanner).
    private static readonly string TestKey = Guid.NewGuid().ToString("N");

    private static RepositoryAgentFileLinks Create(string? key = null) =>
        new(
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["EzofisAuth:SigningKey"] = key ?? TestKey,
                    ["RepositoryStorage:AgentFileBaseUrl"] = "http://api.test/api"
                })
                .Build(),
            items: null!, // not used by token checks
            NullLogger<RepositoryAgentFileLinks>.Instance);

    [Fact]
    public void Token_RoundTrips_TenantFolderAndItem()
    {
        var links = Create();
        var (tenant, repo, item) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        var token = links.CreateToken(tenant, repo, item, DateTimeOffset.UtcNow.AddMinutes(5));

        Assert.True(links.TryReadToken(token, out var file));
        Assert.Equal((tenant, repo, item), (file!.TenantId, file.RepositoryId, file.ItemId));
    }

    [Fact]
    public void ExpiredTamperedOrForeignTokens_AreRefused()
    {
        var links = Create();
        var expired = links.CreateToken(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), DateTimeOffset.UtcNow.AddMinutes(-1));
        var good = links.CreateToken(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), DateTimeOffset.UtcNow.AddMinutes(5));
        var tampered = "x" + good[1..];
        var otherKey = Create(Guid.NewGuid().ToString("N")).CreateToken(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), DateTimeOffset.UtcNow.AddMinutes(5));

        Assert.False(links.TryReadToken(expired, out _));
        Assert.False(links.TryReadToken(tampered, out _));
        Assert.False(links.TryReadToken(otherKey, out _));
        Assert.False(links.TryReadToken("not-a-token", out _));
        Assert.False(links.TryReadToken("", out _));
    }

    [Fact]
    public async Task WithoutRepositoryItem_TheStoredPathIsKept()
    {
        IRepositoryAgentFileLinks links = Create();
        Assert.Equal("archive/a.pdf", await links.ForAgentAsync(Guid.NewGuid(), null, Guid.NewGuid(), "archive/a.pdf"));
        Assert.Equal("archive/a.pdf", await links.ForAgentAsync(Guid.NewGuid(), Guid.NewGuid(), Guid.Empty, "archive/a.pdf"));
    }
}
