using System.Reflection;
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

    [Theory]
    [InlineData("http://api:5000/api", "http://127.0.0.1:5000/api", "http://api:5000/api")]
    [InlineData(null, "http://127.0.0.1:5000/api/", "http://127.0.0.1:5000/api")]
    [InlineData("  ", "http://127.0.0.1:5000/api", "http://127.0.0.1:5000/api")]
    [InlineData(null, null, null)]
    public void AgentFileBaseUrl_FallsBackToTheAgentsApiBase(string? agentFileBaseUrl, string? ezofisApiBase, string? expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["RepositoryStorage:AgentFileBaseUrl"] = agentFileBaseUrl,
                ["EZOFIS_API_BASE"] = ezofisApiBase
            })
            .Build();

        Assert.Equal(expected, RepositoryAgentFileLinks.AgentFileBaseUrl(configuration));
    }

    /// <summary>
    /// The nonprod / prod stamps set only EZOFIS_API_BASE (shared App Settings): a OneDrive / Google Drive item must
    /// still reach the AP agent as a signed link under it, not as a blob path the agent cannot read.
    /// </summary>
    [Theory]
    [InlineData("ONEDRIVE", true)]
    [InlineData("GOOGLE_DRIVE", true)]
    [InlineData("GCP", true)]
    [InlineData("EZOFIS", false)]
    public async Task CloudItem_GetsASignedLink_FromEzofisApiBaseAlone(string providerCode, bool expectLink)
    {
        var (tenant, repo, item) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        IRepositoryAgentFileLinks links = new RepositoryAgentFileLinks(
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["EzofisAuth:SigningKey"] = TestKey,
                    ["EZOFIS_API_BASE"] = "http://127.0.0.1:5000/api"
                })
                .Build(),
            ItemQueryStub.For(new RepositoryItemDetailDto(
                item, "INV-1.pdf", "archive/AP/Inbox/Inbox/INV-1.pdf", "pdf", 10, Guid.NewGuid(), providerCode,
                new Dictionary<string, object?>())),
            NullLogger<RepositoryAgentFileLinks>.Instance);

        var path = await links.ForAgentAsync(tenant, repo, item, "archive/AP/Inbox/Inbox/INV-1.pdf");

        if (!expectLink)
        {
            Assert.Equal("archive/AP/Inbox/Inbox/INV-1.pdf", path);
            return;
        }

        // The agents only fetch links that start with their EZOFIS_API_BASE + "/storage/signed/".
        const string prefix = "http://127.0.0.1:5000/api/storage/signed/";
        Assert.StartsWith(prefix, path);
        Assert.True(links.TryReadToken(path![prefix.Length..], out var file));
        Assert.Equal((tenant, repo, item), (file!.TenantId, file.RepositoryId, file.ItemId));
    }

    /// <summary>IRepositoryItemQueryService that only answers GetItemAsync.</summary>
    public class ItemQueryStub : DispatchProxy
    {
        private RepositoryItemDetailDto? _item;

        public static IRepositoryItemQueryService For(RepositoryItemDetailDto item)
        {
            var proxy = Create<IRepositoryItemQueryService, ItemQueryStub>();
            ((ItemQueryStub)(object)proxy)._item = item;
            return proxy;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == nameof(IRepositoryItemQueryService.GetItemAsync)
                ? Task.FromResult(_item)
                : throw new NotSupportedException(targetMethod?.Name);
    }
}
