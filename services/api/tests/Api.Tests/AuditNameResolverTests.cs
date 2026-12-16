using SaaSApp.Api.Services.AuditLog;

namespace SaaSApp.Api.Tests;

/// <summary>Audit &amp; Logs shows field names in words, not column names.</summary>
public sealed class AuditNameResolverTests
{
    [Theory]
    [InlineData("PermissionKey", "Permission key")]
    [InlineData("Role", "Role")]
    [InlineData("IsDefaultLanding", "Is default landing")]
    [InlineData("AccountExpiryDate", "Account expiry date")]
    [InlineData("ModifiedAtUtc", "Modified at")]
    [InlineData("first_name", "first name")]
    [InlineData("PII", "PII")]
    public void Label_puts_column_names_in_words(string field, string expected) =>
        Assert.Equal(expected, AuditNameResolver.Label(field));
}
