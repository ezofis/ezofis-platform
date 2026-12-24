using SaaSApp.Repository.Application;

namespace SaaSApp.Api.Tests;

public sealed class RepositoryMetadataParserTests
{
    // A folder with no fields files with "{}"; rejecting it failed the save, the request start and its attachment.
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("""{"Supplier":"","Total":null}""")]
    public void Empty_details_are_not_an_error(string? json) =>
        Assert.True(RepositoryMetadataParser.HasNoValues(json));

    [Theory]
    [InlineData("""{"Supplier":"Acme"}""")]
    [InlineData("""["Acme"]""")]
    [InlineData("Supplier=Acme")]
    public void Unread_details_are_still_reported(string json) =>
        Assert.False(RepositoryMetadataParser.HasNoValues(json));
}
