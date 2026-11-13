using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Options;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class HelpVideoLinkServiceTests
{
    // Local storage emulator shortcut; nothing is contacted for these checks.
    private const string EmulatorConnection = "UseDevelopmentStorage=true";

    private static HelpVideoLinkService Service(string blobStorageConnection = "") =>
        new(Microsoft.Extensions.Options.Options.Create(new HelpVideoOptions()),
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["EzofisBlobStorage:ConnectionString"] = blobStorageConnection })
                .Build());

    [Theory]
    [InlineData("01_Folder_Details.mp4")]
    [InlineData("02_Fields.mp4")]
    [InlineData("05_Review.webm")]
    public void ValidNames_AreAccepted(string name) => Assert.True(HelpVideoLinkService.IsValidFileName(name));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("../ezts-tenant/secret.pdf")]
    [InlineData("folder/01_Fields.mp4")]
    [InlineData("..mp4")]
    [InlineData("01_Fields.mp4?sv=1")]
    [InlineData("contract.pdf")]
    [InlineData("01 Fields.mp4")]
    public void OtherNames_AreRejected(string? name) => Assert.False(HelpVideoLinkService.IsValidFileName(name));

    [Fact]
    public async Task BadName_IsRejectedBeforeStorageIsTouched()
    {
        var result = await Service(EmulatorConnection).CreateLinkAsync("../other-container/file.pdf", default);
        Assert.Equal(HelpVideoLinkService.Outcome.InvalidName, result.Outcome);
        Assert.Null(result.Url);
    }

    [Fact]
    public async Task NoStorageConfigured_SaysNotConfigured()
    {
        var result = await Service().CreateLinkAsync("02_Fields.mp4", default);
        Assert.Equal(HelpVideoLinkService.Outcome.NotConfigured, result.Outcome);
    }

    [Fact]
    public async Task ConnectionWithoutAccountKey_CannotSign()
    {
        var result = await Service("BlobEndpoint=https://example.blob.core.windows.net/;SharedAccessSignature=sv=2024&sig=x")
            .CreateLinkAsync("02_Fields.mp4", default);
        Assert.Equal(HelpVideoLinkService.Outcome.NotConfigured, result.Outcome);
    }

    [Fact]
    public void LinkLifetime_IsKeptShort()
    {
        Assert.Equal(TimeSpan.FromMinutes(5), HelpVideoLinkService.LinkLifetime(0));
        Assert.Equal(TimeSpan.FromMinutes(60), HelpVideoLinkService.LinkLifetime(60));
        Assert.Equal(TimeSpan.FromHours(12), HelpVideoLinkService.LinkLifetime(100_000));
    }
}
