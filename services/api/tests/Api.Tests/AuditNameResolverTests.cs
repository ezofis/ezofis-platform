using System.Text.Json;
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

    [Theory]
    [InlineData("workflow_user.created", "Workflow access given")]
    [InlineData("workflow_user.deleted", "Workflow access removed")]
    [InlineData("workflow_user.updated", "Workflow access changed")]
    public void Workflow_access_titles_say_what_happened(string action, string expected) =>
        Assert.Equal(expected, AuditNameResolver.AccessTitle(new AuditEventRow(
            Guid.NewGuid(), DateTimeOffset.UtcNow, "access", action, "Workflow User created", "info", "success",
            "user", null, null, "workflow_user", null, null, null, null, null)));

    [Theory]
    [InlineData("""{"field":"GroupId","old":null,"new":null}""", true)]
    [InlineData("""{"field":"UserCategory","new":""}""", true)]
    [InlineData("""{"field":"Settings","large":true}""", false)]
    [InlineData("""{"field":"Name","old":null,"new":"RAJA"}""", false)]
    public void Changes_with_no_value_on_either_side_are_hidden(string change, bool hidden) =>
        Assert.Equal(hidden, AuditNameResolver.IsEmptyChange(JsonDocument.Parse(change).RootElement));
}
