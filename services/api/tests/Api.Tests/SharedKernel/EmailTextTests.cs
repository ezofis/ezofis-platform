using SaaSApp.SharedKernel.Text;

namespace SaaSApp.Api.Tests.SharedKernel;

public sealed class EmailTextTests
{
    [Theory]
    [InlineData("\u2060qadm.reviewer@example.com", "qadm.reviewer@example.com")] // word joiner
    [InlineData("qadm.reviewer@example.com\u200B", "qadm.reviewer@example.com")] // zero-width space
    [InlineData("\uFEFFqadm.reviewer@example.com", "qadm.reviewer@example.com")] // byte order mark
    [InlineData("  qadm\u200E.reviewer@example.com \t", "qadm.reviewer@example.com")] // direction mark and white space
    [InlineData("qadm.reviewer@example.com", "qadm.reviewer@example.com")]
    [InlineData("Qadm.Reviewer@Example.com", "Qadm.Reviewer@Example.com")] // case is left alone
    public void Clean_removes_invisible_characters_and_surrounding_white_space(string input, string expected) =>
        Assert.Equal(expected, EmailText.Clean(input));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\u2060\u200B")]
    public void Clean_returns_empty_when_nothing_visible_is_left(string? input) =>
        Assert.Equal(string.Empty, EmailText.Clean(input));

    [Fact]
    public void CleanOrNull_keeps_null() => Assert.Null(EmailText.CleanOrNull(null));
}
