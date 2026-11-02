using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SaaSApp.Api.Controllers.Admin;
using SaaSApp.Security;

namespace SaaSApp.Api.Tests;

public class PlatformStaffTests
{
    private const string StaffTenant = "aaaaaaaa-0000-4000-8000-000000000001";
    private const string OtherStaffTenant = "aaaaaaaa-0000-4000-8000-000000000002";
    private const string CustomerTenant = "27c3bd05-d668-47f9-926e-5223aeef28f3";

    private static PlatformStaffOptions Staff(params string[] tenants) =>
        new() { TenantIds = tenants.ToList() };

    private static ClaimsPrincipal User(string issuer, string role, string tenant, params Claim[] extra)
    {
        var claims = new List<Claim> { new("sub", Guid.NewGuid().ToString()), new("role", role), new("tid", tenant) };
        if (issuer.Length > 0)
            claims.Add(new Claim("iss", issuer));
        claims.AddRange(extra);
        return new ClaimsPrincipal(new ClaimsIdentity(claims, "test", "name", "role"));
    }

    // ----------------------------------------------------------------- who is staff

    [Theory]
    [InlineData("Admin")]
    [InlineData("TenantAdmin")]
    [InlineData("Administrator")]
    [InlineData("admin")]
    public void AdminOfAStaffTenant_IsStaff(string role)
    {
        Assert.True(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", role, StaffTenant), Staff(StaffTenant)));
    }

    [Fact]
    public void ACustomersOwnAdmin_IsNotStaff()
    {
        // The bug being fixed: before, this person could register tenants and run platform operations.
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", CustomerTenant), Staff(StaffTenant)));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "TenantAdmin", CustomerTenant), Staff(StaffTenant)));
    }

    [Theory]
    [InlineData("PlatformAdmin")]
    [InlineData("Admin ")]
    [InlineData("SuperAdmin")]
    [InlineData("EZOFIS Staff")]
    public void ACustomerCannotBecomeStaffByNamingARole(string customRole)
    {
        // Customers can create roles with any name, so the role name must never decide this.
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", customRole, CustomerTenant), Staff(StaffTenant)));
    }

    [Theory]
    [InlineData("TenantUser")]
    [InlineData("ExternalUser")]
    [InlineData("PlatformAdmin")]   // a role name alone, even inside the staff tenant, is not enough
    [InlineData("")]
    public void AStaffTenantMemberWhoIsNotAnAdmin_IsNotStaff(string role)
    {
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", role, StaffTenant), Staff(StaffTenant)));
    }

    [Fact]
    public void OnlyTokensThisApiIssued_CanBeStaff()
    {
        var staff = Staff(StaffTenant);

        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("https://login.microsoftonline.com/x/v2.0", "Admin", StaffTenant), staff));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("https://example.auth0.com/", "Admin", StaffTenant), staff));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("", "Admin", StaffTenant), staff));          // no issuer claim at all
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("ezofis", "Admin", StaffTenant), staff));    // issuer is exact
    }

    [Fact]
    public void AServiceToken_IsNeverStaff_EvenInAStaffTenant()
    {
        var token = User("Ezofis", "Admin", StaffTenant, new Claim("svc", "agents"));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(token, Staff(StaffTenant)));
    }

    [Fact]
    public void NotSignedIn_IsNotStaff()
    {
        Assert.False(PlatformStaffHandler.IsPlatformStaff(new ClaimsPrincipal(new ClaimsIdentity()), Staff(StaffTenant)));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(new ClaimsPrincipal(), Staff(StaffTenant)));
    }

    [Fact]
    public void WithNoStaffTenantConfigured_NobodyIsStaff_EvenAnAdminNamedAnything()
    {
        // Fails closed: until a staff tenant is set, the platform routes are unavailable to everyone.
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", StaffTenant), Staff()));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", CustomerTenant), Staff()));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", StaffTenant), Staff("", "  ", "not-a-guid")));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not-a-guid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public void ATokenWithoutAUsableTenant_IsNotStaff(string? tid)
    {
        var claims = new List<Claim> { new("iss", "Ezofis"), new("role", "Admin") };
        if (tid is not null)
            claims.Add(new Claim("tid", tid));
        var user = new ClaimsPrincipal(new ClaimsIdentity(claims, "test", "name", "role"));

        Assert.False(PlatformStaffHandler.IsPlatformStaff(user, Staff(StaffTenant)));
    }

    [Fact]
    public void MoreThanOneStaffTenant_AndCaseAndSpacesInTheSetting_Work()
    {
        var staff = Staff(" " + StaffTenant.ToUpperInvariant() + " ", OtherStaffTenant);

        Assert.True(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", StaffTenant), staff));
        Assert.True(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", OtherStaffTenant), staff));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", CustomerTenant), staff));
    }

    [Fact]
    public void TheIssuerCanBeConfigured()
    {
        var options = new PlatformStaffOptions { TenantIds = { StaffTenant }, Issuer = "EzofisProd" };

        Assert.True(PlatformStaffHandler.IsPlatformStaff(User("EzofisProd", "Admin", StaffTenant), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", StaffTenant), options));
    }

    // ------------------------------------------------- the policy as the app wires it

    private static IAuthorizationService Authorization(PlatformStaffOptions staff, string[]? schemes = null)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton(Microsoft.Extensions.Options.Options.Create(staff));
        services.AddSaaSAppAuthorizationPolicies(schemes);
        return services.BuildServiceProvider().GetRequiredService<IAuthorizationService>();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ThePolicy_AllowsStaff_AndRefusesACustomersAdmin(bool withSchemes)
    {
        var auth = Authorization(Staff(StaffTenant), withSchemes ? new[] { "Bearer" } : null);

        var staff = await auth.AuthorizeAsync(User("Ezofis", "Admin", StaffTenant), null, AuthorizationPolicies.PlatformStaff);
        var customer = await auth.AuthorizeAsync(User("Ezofis", "Admin", CustomerTenant), null, AuthorizationPolicies.PlatformStaff);
        var anonymous = await auth.AuthorizeAsync(new ClaimsPrincipal(new ClaimsIdentity()), null, AuthorizationPolicies.PlatformStaff);

        Assert.True(staff.Succeeded);
        Assert.False(customer.Succeeded);
        Assert.False(anonymous.Succeeded);
    }

    [Fact]
    public async Task TheOrdinaryAdminPolicy_IsUnchangedForCustomerAdmins()
    {
        // Customers' own admin screens still work: only the platform routes moved to the staff policy.
        var auth = Authorization(Staff(StaffTenant));

        var result = await auth.AuthorizeAsync(User("Ezofis", "Admin", CustomerTenant), null, AuthorizationPolicies.Admin);

        Assert.True(result.Succeeded);
    }

    // ------------------------------------------------ keep new platform routes locked

    [Fact]
    public void EveryPlatformRoute_RequiresThePlatformStaffPolicy_AndNothingIsAnonymous()
    {
        var assembly = typeof(TenantsController).Assembly;
        var platform = assembly.GetTypes()
            .Where(t => typeof(ControllerBase).IsAssignableFrom(t) && !t.IsAbstract)
            .Where(t => t.Namespace?.StartsWith("SaaSApp.Api.Controllers.Admin", StringComparison.Ordinal) == true
                        || t.GetCustomAttributes<RouteAttribute>(true).Any(r =>
                            r.Template.StartsWith("api/admin", StringComparison.OrdinalIgnoreCase)))
            .ToList();

        Assert.NotEmpty(platform);
        foreach (var type in platform)
        {
            var policies = type.GetCustomAttributes<AuthorizeAttribute>(true).Select(a => a.Policy).ToList();
            Assert.True(policies.Contains(AuthorizationPolicies.PlatformStaff),
                $"{type.Name} is a platform route and must use the PlatformStaff policy (found: {string.Join(", ", policies)}).");
            Assert.Empty(type.GetCustomAttributes<AllowAnonymousAttribute>(true));
            foreach (var method in type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
                Assert.Empty(method.GetCustomAttributes<AllowAnonymousAttribute>(true));
        }
    }

    [Fact]
    public void TheTenantsController_IsOnThePlatformStaffPolicy_NotTheCustomerAdminPolicy()
    {
        var policies = typeof(TenantsController).GetCustomAttributes<AuthorizeAttribute>(true).Select(a => a.Policy).ToList();

        Assert.Contains(AuthorizationPolicies.PlatformStaff, policies);
        Assert.DoesNotContain(AuthorizationPolicies.Admin, policies);
    }
}
