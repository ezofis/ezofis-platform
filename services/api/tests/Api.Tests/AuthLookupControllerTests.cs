using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Api.Controllers.Auth;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Tests;

public class AuthLookupControllerTests
{
    /// <summary>Fails the test if the controller reaches the catalog database.</summary>
    private sealed class NoDatabaseFactory : IDbContextFactory<CatalogDbContext>
    {
        public int Calls { get; private set; }

        public CatalogDbContext CreateDbContext()
        {
            Calls++;
            throw new InvalidOperationException("The catalog database must not be called for this input.");
        }
    }

    [Theory]
    [InlineData("user\0@example.com")]
    [InlineData("\0")]
    [InlineData("user@example.com\0")]
    public async Task Email_with_a_NUL_character_is_rejected_before_the_database(string email)
    {
        var factory = new NoDatabaseFactory();
        var controller = new AuthLookupController(factory);

        var result = await controller.GetTenantsByEmail(email, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(result);
        Assert.Contains("Email is invalid.", badRequest.Value?.ToString());
        Assert.Equal(0, factory.Calls);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task Missing_email_is_still_rejected_as_required(string? email)
    {
        var factory = new NoDatabaseFactory();
        var controller = new AuthLookupController(factory);

        var result = await controller.GetTenantsByEmail(email, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(result);
        Assert.Contains("Email is required.", badRequest.Value?.ToString());
        Assert.Equal(0, factory.Calls);
    }

    [Fact]
    public async Task A_normal_email_goes_on_to_the_catalog_lookup()
    {
        var factory = new NoDatabaseFactory();
        var controller = new AuthLookupController(factory);

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => controller.GetTenantsByEmail("user@example.com", CancellationToken.None));
        Assert.Equal(1, factory.Calls);
    }

    [Fact]
    public void External_user_memberships_are_left_out_when_the_person_has_a_workspace()
    {
        var rows = new List<(string Name, string Role)>
        {
            ("Ezofis", "TenantUser"),
            ("Shared with me", "ExternalUser"),
            ("Own workspace", "Admin"),
            ("Signed for", "externaluser"),
        };

        var kept = AuthLookupController.WithoutExternalUsers(rows, r => r.Role);

        Assert.Equal(new[] { "Ezofis", "Own workspace" }, kept.Select(r => r.Name));
    }

    [Fact]
    public void Someone_who_is_only_an_external_user_keeps_those_memberships()
    {
        var rows = new List<(string Name, string Role)>
        {
            ("Shared with me", "ExternalUser"),
            ("Signed for", "ExternalUser"),
        };

        var kept = AuthLookupController.WithoutExternalUsers(rows, r => r.Role);

        Assert.Equal(2, kept.Count);
    }
}
