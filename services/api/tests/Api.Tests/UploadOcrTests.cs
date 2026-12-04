using SaaSApp.Api.Services.Files;
using SaaSApp.Repository.Application.Contracts;
using Xunit;

namespace SaaSApp.Api.Tests;

public class UploadOcrTests
{
    [Fact]
    public void Merge_keeps_the_persons_values_and_fills_the_rest()
    {
        var given = new Dictionary<string, string> { ["Invoice Number"] = "INV-1" };
        var (merged, filled) = UploadOcr.Merge(given,
        [
            new UploadIndexFieldDto("InvoiceNumber", "WRONG"),
            new UploadIndexFieldDto("Supplier", "Lakeside"),
            new UploadIndexFieldDto("Amount", " "),
        ]);

        Assert.Equal("INV-1", merged["Invoice Number"]);
        Assert.False(merged.ContainsKey("InvoiceNumber"));
        Assert.Equal("Lakeside", merged["Supplier"]);
        Assert.False(merged.ContainsKey("Amount"));
        Assert.Equal(["Supplier"], filled.Keys);
    }

    [Fact]
    public void Merge_without_ocr_values_changes_nothing()
    {
        var (merged, filled) = UploadOcr.Merge(new Dictionary<string, string> { ["Supplier"] = "A" }, null);
        Assert.Equal("A", Assert.Single(merged).Value);
        Assert.Empty(filled);
    }
}
