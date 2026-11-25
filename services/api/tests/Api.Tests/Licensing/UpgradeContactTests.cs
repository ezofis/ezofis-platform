using SaaSApp.Api.Services.Licensing;

namespace SaaSApp.Api.Tests.Licensing;

public sealed class UpgradeContactTests
{
    [Theory]
    [InlineData("+91 98765 43210")]
    [InlineData("(044) 2345-6789")]
    [InlineData("+1-415-555-0100")]
    public void Accepts_valid_contact_and_trims(string phone)
    {
        var (c, error) = UpgradeContact.Create("  Acme Ltd ", $" {phone} ", " admin@example.com ");
        Assert.Null(error);
        Assert.Equal(new UpgradeContact("Acme Ltd", phone, "admin@example.com"), c);
    }

    [Theory]
    [InlineData("", "+91 98765 43210", "admin@example.com", "organisation")]
    [InlineData("Acme", "", "admin@example.com", "phone")]
    [InlineData("Acme", "12-34", "admin@example.com", "phone")]
    [InlineData("Acme", "call me", "admin@example.com", "phone")]
    [InlineData("Acme", "+91 98765 43210", "admin", "email")]
    [InlineData("Acme", "+91 98765 43210", "Admin <admin@example.com>", "email")]
    public void Rejects_missing_or_invalid_fields(string org, string phone, string email, string field)
    {
        var (c, error) = UpgradeContact.Create(org, phone, email);
        Assert.Null(c);
        Assert.Contains(field, error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Round_trips_as_camel_case_json()
    {
        var c = new UpgradeContact("Acme Ltd", "+91 98765 43210", "admin@example.com");
        var json = c.ToJson();
        Assert.Contains("\"orgName\"", json);
        Assert.Equal(c, UpgradeContact.FromJson(json));
        Assert.Null(UpgradeContact.FromJson(null));
        Assert.Null(UpgradeContact.FromJson("not json"));
    }
}
