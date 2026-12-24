using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>Which files the agent step reads itself because the agents cannot reach them by blob path.</summary>
public sealed class AgentConnectedFileTests
{
    private static readonly byte[] Content = [1, 2, 3, 4];

    [Theory]
    [InlineData("GCP", false)]
    [InlineData("ONEDRIVE", false)]
    [InlineData("ONE_DRIVE", false)]
    [InlineData("GOOGLE_DRIVE", false)]
    [InlineData("GoogleDrive", false)]
    [InlineData("EZOFIS", true)]
    [InlineData(null, true)]
    public void Only_ezofis_storage_travels_by_blob_path(string? code, bool ezofis) =>
        Assert.Equal(ezofis, StorageRef.From(code).IsEzofis);

    [Fact]
    public async Task A_file_outside_ezofis_is_read_through_the_repository()
    {
        Assert.Equal(Content, await Read(outside: true, maxBytes: 100));
    }

    [Fact]
    public async Task A_file_in_ezofis_storage_is_left_to_its_blob_path()
    {
        Assert.Null(await Read(outside: false, maxBytes: 100));
    }

    [Fact]
    public async Task A_file_over_the_limit_is_not_returned()
    {
        Assert.Null(await Read(outside: true, maxBytes: 3));
    }

    private static Task<byte[]?> Read(bool outside, long maxBytes)
    {
        var (links, linksStub) = StubProxy<IRepositoryAgentFileLinks>.Create();
        linksStub.Handlers["IsOutsideEzofisAsync"] = _ => Task.FromResult(outside);
        var (items, itemsStub) = StubProxy<IRepositoryItemQueryService>.Create();
        itemsStub.Handlers["OpenItemFileAsync"] = _ => Task.FromResult<RepositoryItemFileContent?>(
            new RepositoryItemFileContent(new MemoryStream(Content), "a.pdf", "application/pdf", null));

        var environment = new AgentStepEnvironment(
            null!, null!, null!, null!, null!, null!, null!, new ConfigurationBuilder().Build(),
            NullLogger<AgentStepEnvironment>.Instance, storageLinks: links, items: items);
        var file = new AgentInputFile(Guid.NewGuid(), "a.pdf", "Invoices/a.pdf", Content.Length, "application/pdf", DateTime.UtcNow,
            Guid.NewGuid(), Guid.NewGuid());
        return environment.TryReadConnectedFileAsync(Guid.NewGuid(), file, maxBytes, CancellationToken.None);
    }
}
