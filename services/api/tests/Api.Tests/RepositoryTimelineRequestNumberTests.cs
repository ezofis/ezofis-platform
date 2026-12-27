using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>A file's timeline names the request it raised by its number, never by its internal id.</summary>
public sealed class RepositoryTimelineRequestNumberTests
{
    private static RepositoryItemTimelineEventDto Event(string title, string description) =>
        new(Guid.Empty, "workflow", title, description, "System", "System", DateTime.UtcNow);

    [Theory]
    [InlineData("REQ-4")]
    [InlineData(null)]
    public void Instance_id_is_replaced_by_the_request_number(string? number)
    {
        var shown = RepositoryItemActivityService.ShowRequestNumber(
            Event("Request initiated for this file", Guid.NewGuid().ToString("D")), number);

        Assert.Equal(number, shown.Description);
    }

    [Fact]
    public void Readable_description_is_kept() =>
        Assert.Equal(
            "Moved to Approval",
            RepositoryItemActivityService.ShowRequestNumber(
                Event("Request initiated for this file", "Moved to Approval"), "REQ-4").Description);
}
