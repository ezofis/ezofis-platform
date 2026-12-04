using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

public class OcrFieldParameterTests
{
    [Theory]
    [InlineData("AMOUNT")]
    [InlineData("Number")]
    [InlineData("decimal")]
    public void A_numeric_field_is_read_as_a_number(string dataType)
    {
        var repo = new RepositoryDetailDto(Guid.NewGuid(), "Invoices", null, Guid.NewGuid(), null, "items_x", "items_x_stage", false,
            [new RepositoryFieldDto(Guid.NewGuid(), "Total", "Total", dataType, 0, false, false)]);

        var line = Assert.Single(OcrFieldParameterBuilder.BuildParameters(null, repo));

        Assert.EndsWith("NUMBER", line);
    }
}
