using SaaSApp.Repository.Infrastructure;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Folder "Version Strategy": the name a re-upload of the same file gets (incremental, timestamp, replace),
/// and which names count as the same file.
/// </summary>
public sealed class RepositoryVersionStrategyTests
{
    private static readonly DateTime Now = new(2026, 1, 1, 10, 0, 5, DateTimeKind.Utc);

    [Theory]
    [InlineData("Incremental Version", "INCREMENTAL")]
    [InlineData("TIMESTAMP", "TIMESTAMP")]
    [InlineData("Timestamp Version", "TIMESTAMP")]
    [InlineData("replace existing", "REPLACE")]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void Normalize_accepts_codes_and_wizard_labels(string? value, string? expected) =>
        Assert.Equal(expected, RepositoryVersionStrategy.Normalize(value));

    [Fact]
    public void Normalize_rejects_unknown_values() =>
        Assert.Throws<ArgumentException>(() => RepositoryVersionStrategy.Normalize("keep everything"));

    [Theory]
    [InlineData(null, 1, "Invoice.pdf")]
    [InlineData(null, 3, "Invoice_v3.pdf")]
    [InlineData("INCREMENTAL", 2, "Invoice_v2.pdf")]
    [InlineData("TIMESTAMP", 1, "Invoice.pdf")]
    [InlineData("TIMESTAMP", 2, "Invoice_20260101_100005.pdf")]
    [InlineData("REPLACE", 1, "Invoice.pdf")]
    [InlineData("REPLACE", 4, "Invoice.pdf")]
    public void BuildFileName_follows_the_strategy(string? strategy, int version, string expected) =>
        Assert.Equal(expected, RepositoryVersionStrategy.BuildFileName("Invoice.pdf", version, strategy, Now));

    [Theory]
    [InlineData("Invoice_20260101_100005.pdf", "TIMESTAMP", "Invoice.pdf")]
    [InlineData("Invoice_v2.pdf", "TIMESTAMP", "Invoice.pdf")]
    [InlineData("Invoice_20260101_100005.pdf", "INCREMENTAL", "Invoice_20260101_100005.pdf")]
    [InlineData("Invoice_20260101_100005.pdf", null, "Invoice_20260101_100005.pdf")]
    [InlineData("Invoice_v2.pdf", "REPLACE", "Invoice.pdf")]
    public void FamilyBaseName_strips_timestamps_only_in_timestamp_folders(string name, string? strategy, string expected) =>
        Assert.Equal(expected, RepositoryVersionStrategy.FamilyBaseName(name, strategy));

    [Fact]
    public void Timestamp_files_are_stored_under_their_own_name()
    {
        var path = RepositoryVersionStrategy.BuildArchivePath(
            "AP", new[] { "Acme" }, "Invoice.pdf", "Invoice_20260101_100005.pdf", 2, "TIMESTAMP");
        Assert.EndsWith("Invoice_20260101_100005.pdf", path);
    }

    [Fact]
    public void Replaced_files_keep_a_separate_stored_copy()
    {
        // The earlier file goes to the trash with its own stored file, so it can still be restored.
        var path = RepositoryVersionStrategy.BuildArchivePath(
            "AP", new[] { "Acme" }, "Invoice.pdf", "Invoice.pdf", 2, "REPLACE");
        Assert.EndsWith("Invoice_v2.pdf", path);
    }
}
