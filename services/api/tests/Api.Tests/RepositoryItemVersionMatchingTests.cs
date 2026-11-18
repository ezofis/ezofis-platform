using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Repository.Infrastructure;
using SaaSApp.Repository.Infrastructure.Services;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Same folder-structure values + same file name = next version of the same document, for every
/// archive path (manual, workflow, AP agent after OCR).
/// </summary>
public sealed class RepositoryItemVersionMatchingTests
{
    [Theory]
    [InlineData("INV-100.pdf", "INV-100.pdf", true)]
    [InlineData("INV-100_v2.pdf", "INV-100.pdf", true)]
    [InlineData("INV-100_V3.PDF", "inv-100.pdf", true)]
    [InlineData("INV-100.pdf", "INV-100_v4.pdf", true)]
    [InlineData("INV-1000.pdf", "INV-100.pdf", false)]
    [InlineData("INV-100.tiff", "INV-100.pdf", false)]
    [InlineData("INVX1.pdf", "INV_1.pdf", false)] // '_' is not a wildcard
    [InlineData("INV_1_v2.pdf", "INV_1.pdf", true)]
    [InlineData("INV-100_final.pdf", "INV-100.pdf", false)]
    [InlineData(null, "INV-100.pdf", false)]
    [InlineData("INV-100.pdf", "", false)]
    public void IsSameFile_matches_only_versions_of_the_same_name(string? existing, string baseName, bool expected) =>
        Assert.Equal(expected, RepositoryItemVersionMatcher.IsSameFile(existing, baseName));

    [Fact]
    public void NextVersion_is_one_when_nothing_matches()
    {
        var existing = new (string?, int?)[] { ("INV-200.pdf", 1), ("Other.pdf", 3) };
        Assert.Equal(1, RepositoryItemVersionMatcher.NextVersion(existing, "INV-100.pdf"));
    }

    [Fact]
    public void NextVersion_is_max_plus_one_of_matching_files()
    {
        var existing = new (string?, int?)[]
        {
            ("INV-100.pdf", 1),
            ("INV-100_v2.pdf", 2),
            ("inv-100_v3.pdf", 3),
            ("INV-1000_v9.pdf", 9),
        };
        Assert.Equal(4, RepositoryItemVersionMatcher.NextVersion(existing, "INV-100.pdf"));
    }

    [Fact]
    public void NextVersion_counts_the_name_suffix_when_the_column_is_missing()
    {
        var existing = new (string?, int?)[] { ("INV-100.pdf", null), ("INV-100_v5.pdf", null) };
        Assert.Equal(6, RepositoryItemVersionMatcher.NextVersion(existing, "INV-100.pdf"));
    }

    [Fact]
    public void StemPrefixPattern_escapes_like_wildcards()
    {
        Assert.Equal(@"INV\_1\%a%", RepositoryItemVersionMatcher.BuildStemPrefixPattern("INV_1%a_v2.pdf"));
    }

    // Supplier / InvoiceNo, InvoiceNo is the file name (highest folder level).
    private static readonly IReadOnlyList<RepositoryFieldDto> ApFields = new[]
    {
        new RepositoryFieldDto(Guid.NewGuid(), "Supplier", "Supplier", "Text", 1, true, true, OrderId: 1),
        new RepositoryFieldDto(Guid.NewGuid(), "Invoice No", "InvoiceNo", "Text", 2, true, true, OrderId: 2),
        new RepositoryFieldDto(Guid.NewGuid(), "Amount", "Amount", "Number", 0, false, false),
    };

    [Fact]
    public void Refile_moves_an_ap_file_out_of_the_inbox_once_ocr_fills_the_fields()
    {
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Supplier"] = "Acme",
            ["InvoiceNo"] = "INV-100",
        };

        var plan = RepositoryItemRefilePlanner.Build(ApFields, metadata, new[] { "Inbox" }, "REF-0001.pdf");

        Assert.True(plan.NeedsMove);
        Assert.Equal(new[] { "Acme" }, plan.FolderNames);
        Assert.Equal("INV-100.pdf", plan.ArchiveBaseFileName);
    }

    [Fact]
    public void Refile_does_nothing_when_the_file_is_already_in_place()
    {
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Supplier"] = "Acme",
            ["InvoiceNo"] = "INV-100",
        };

        Assert.False(RepositoryItemRefilePlanner.Build(ApFields, metadata, new[] { "Acme" }, "INV-100.pdf").NeedsMove);
        // An existing version keeps its place: INV-100_v2.pdf is still "INV-100.pdf" in Acme.
        Assert.False(RepositoryItemRefilePlanner.Build(ApFields, metadata, new[] { "Acme" }, "INV-100_v2.pdf").NeedsMove);
    }

    [Fact]
    public void Refile_treats_folder_values_that_differ_only_in_case_as_the_same_folder()
    {
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Supplier"] = "ACME",
            ["InvoiceNo"] = "INV-100",
        };

        Assert.False(RepositoryItemRefilePlanner.Build(ApFields, metadata, new[] { "Acme" }, "INV-100.pdf").NeedsMove);
    }

    [Fact]
    public void Refile_keeps_the_inbox_while_folder_values_are_still_missing()
    {
        var metadata = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        var plan = RepositoryItemRefilePlanner.Build(ApFields, metadata, new[] { "Inbox" }, "scan.pdf");

        Assert.False(plan.NeedsMove);
        Assert.Equal(new[] { "Inbox" }, plan.FolderNames);
    }

    [Fact]
    public void Refile_formats_dates_like_a_reupload()
    {
        Assert.Equal("2026-11-18", RepositoryItemRefilePlanner.FormatValue(new DateTime(2026, 11, 18, 10, 0, 0)));
        Assert.Equal("12.5", RepositoryItemRefilePlanner.FormatValue(12.5m));
        Assert.Null(RepositoryItemRefilePlanner.FormatValue(DBNull.Value));
    }
}
