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

    // ------------------------------------------------ named people (PlatformStaff:Emails)

    // Built at runtime so no address-looking literal sits next to a key-looking one.
    private static readonly string Domain = string.Concat("ezofis", ".", "com");
    private static string Mail(string local) => local + "@" + Domain;

    private static PlatformStaffOptions People(params string[] emails) =>
        new() { Emails = emails.ToList() };

    private static ClaimsPrincipal Person(string issuer, string email, string tenant, string role = "User", params Claim[] extra) =>
        User(issuer, role, tenant, new[] { new Claim("email", email) }.Concat(extra).ToArray());

    [Fact]
    public void AListedEmail_IsStaff_InAnyTenant_WithoutBeingAnAdmin()
    {
        var options = People(Mail("alice"), Mail("bob"));

        Assert.True(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("alice"), CustomerTenant), options));
        Assert.True(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("bob"), StaffTenant, "TenantUser"), options));
        Assert.Equal(PlatformStaffAccess.Email, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("alice"), CustomerTenant), options));
    }

    [Fact]
    public void AnUnlistedEmail_IsNotStaff()
    {
        var options = People(Mail("alice"));

        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("carol"), CustomerTenant, "Admin"), options));
    }

    [Fact]
    public void TheSameEmailFromEntraOrAuth0_IsNotStaff()
    {
        var options = People(Mail("alice"));

        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("https://login.microsoftonline.com/x/v2.0", Mail("alice"), CustomerTenant), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("https://example.auth0.com/", Mail("alice"), CustomerTenant), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("", Mail("alice"), CustomerTenant), options));
    }

    [Fact]
    public void AServiceToken_WithAListedEmail_IsNotStaff()
    {
        var options = People(Mail("alice"));

        Assert.False(PlatformStaffHandler.IsPlatformStaff(
            Person("Ezofis", Mail("alice"), CustomerTenant, "User", new Claim("svc", "agents")), options));
    }

    [Fact]
    public void TheEmailMatch_IgnoresCaseAndSpaces_ButIsExact()
    {
        var options = People("  " + Mail("Alice").ToUpperInvariant() + " ");

        Assert.True(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("alice"), CustomerTenant), options));
        Assert.True(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", " " + Mail("ALICE"), CustomerTenant), options));
    }

    [Theory]
    [InlineData("alice@ezofis.com.evil.test")]      // longer domain
    [InlineData("alice@mail.ezofis.com")]            // subdomain
    [InlineData("alice@ezofis.co")]                  // lookalike
    [InlineData("alice@ezofis-com.test")]
    [InlineData("xalice@ezofis.com")]                // substring of the local part
    [InlineData("alice@ezofis.comx")]
    [InlineData("alice+tag@ezofis.com")]
    [InlineData("bob@ezofis.com")]                   // same domain, not listed: no domain matching
    [InlineData("")]
    public void LookalikeAndSubstringEmails_AreNotStaff(string email)
    {
        var options = People("alice@ezofis.com");

        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", email, CustomerTenant, "Admin"), options));
    }

    [Theory]
    [InlineData("*")]
    [InlineData("*@ezofis.com")]
    [InlineData("@ezofis.com")]
    [InlineData("ezofis.com")]
    public void WildcardAndDomainEntries_NeverMatch(string entry)
    {
        var options = People(entry);

        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("alice"), CustomerTenant, "Admin"), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", "someone@example.test", CustomerTenant, "Admin"), options));
    }

    [Fact]
    public void ATokenWithNoEmail_IsNotStaff()
    {
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", CustomerTenant), People(Mail("alice"))));
    }

    [Fact]
    public void ATokenWithSeveralEmails_NeedsEveryOneListed()
    {
        var options = People(Mail("alice"));
        var mixed = Person("Ezofis", Mail("alice"), CustomerTenant, "User", new Claim("email", "someone@example.test"));

        Assert.False(PlatformStaffHandler.IsPlatformStaff(mixed, options));
    }

    [Fact]
    public void TheMappedEmailClaimType_IsAlsoRead()
    {
        var user = User("Ezofis", "User", CustomerTenant, new Claim(ClaimTypes.Email, Mail("alice")));

        Assert.True(PlatformStaffHandler.IsPlatformStaff(user, People(Mail("alice"))));
    }

    [Fact]
    public void TheTenantAdminPath_StillWorks_WhenEmailsAreAlsoConfigured()
    {
        var options = new PlatformStaffOptions { TenantIds = { StaffTenant }, Emails = { Mail("alice") } };

        Assert.Equal(PlatformStaffAccess.TenantAdmin, PlatformStaffHandler.Evaluate(User("Ezofis", "Admin", StaffTenant), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(User("Ezofis", "Admin", CustomerTenant), options));
    }

    [Fact]
    public void WithBothListsEmpty_NobodyIsStaff()
    {
        var options = new PlatformStaffOptions { Emails = { "", "   " } };

        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", Mail("alice"), StaffTenant, "Admin"), options));
        Assert.False(PlatformStaffHandler.IsPlatformStaff(Person("Ezofis", "", StaffTenant, "Admin"), options));
    }

    [Fact]
    public async Task ThePolicy_AllowsAListedPerson_AndRefusesTheSameEmailFromAnotherIssuer()
    {
        var auth = Authorization(People(Mail("alice")));

        var listed = await auth.AuthorizeAsync(Person("Ezofis", Mail("alice"), CustomerTenant), null, AuthorizationPolicies.PlatformStaff);
        var external = await auth.AuthorizeAsync(Person("https://example.auth0.com/", Mail("alice"), CustomerTenant), null, AuthorizationPolicies.PlatformStaff);

        Assert.True(listed.Succeeded);
        Assert.False(external.Succeeded);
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

    // ------------------------------------------------ two-step sign-in (PlatformStaff:RequireTwoFactor)

    private static Claim[] SecondStep() =>
        AuthenticationMethods.PasswordAndSecondStep.Select(m => new Claim("amr", m)).ToArray();

    private static Claim[] PasswordOnlyAmr() =>
        AuthenticationMethods.PasswordOnly.Select(m => new Claim("amr", m)).ToArray();

    [Fact]
    public void RequireTwoFactor_IsOffByDefault()
    {
        Assert.False(new PlatformStaffOptions().RequireTwoFactor);
    }

    [Fact]
    public void WhenOff_AnyTokenQualifies_WithOrWithoutTheClaim()
    {
        var options = People(Mail("alice"));

        Assert.Equal(PlatformStaffAccess.Email, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("alice"), CustomerTenant), options));
        Assert.Equal(PlatformStaffAccess.Email, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("alice"), CustomerTenant, "User", PasswordOnlyAmr()), options));
        Assert.Equal(PlatformStaffAccess.Email, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("alice"), CustomerTenant, "User", SecondStep()), options));
    }

    [Fact]
    public void WhenOn_ATokenWithTwoStep_IsStaff()
    {
        var options = People(Mail("alice"));
        options.RequireTwoFactor = true;

        var user = Person("Ezofis", Mail("alice"), CustomerTenant, "User", SecondStep());
        Assert.Equal(PlatformStaffAccess.Email, PlatformStaffHandler.Evaluate(user, options));
        Assert.True(PlatformStaffHandler.IsPlatformStaff(user, options));
    }

    [Fact]
    public void WhenOn_APasswordOnlyOrClaimlessToken_IsNotStaff_AndSaysWhy()
    {
        var options = People(Mail("alice"));
        options.RequireTwoFactor = true;

        foreach (var user in new[]
                 {
                     Person("Ezofis", Mail("alice"), CustomerTenant),
                     Person("Ezofis", Mail("alice"), CustomerTenant, "User", PasswordOnlyAmr()),
                     Person("Ezofis", Mail("alice"), CustomerTenant, "User", new Claim("amr", "otp")),
                 })
        {
            Assert.Equal(PlatformStaffAccess.TwoFactorRequired, PlatformStaffHandler.Evaluate(user, options));
            Assert.False(PlatformStaffHandler.IsPlatformStaff(user, options));
        }
    }

    [Fact]
    public void WhenOn_TheStaffTenantAdminPath_AlsoNeedsTwoStep()
    {
        var options = new PlatformStaffOptions { TenantIds = { StaffTenant }, RequireTwoFactor = true };

        Assert.Equal(PlatformStaffAccess.TwoFactorRequired, PlatformStaffHandler.Evaluate(User("Ezofis", "Admin", StaffTenant), options));
        Assert.Equal(PlatformStaffAccess.TenantAdmin, PlatformStaffHandler.Evaluate(User("Ezofis", "Admin", StaffTenant, SecondStep()), options));
    }

    [Fact]
    public void WhenOn_ANonStaffPerson_IsStillJustNotStaff_NotToldToUseTwoStep()
    {
        var options = People(Mail("alice"));
        options.RequireTwoFactor = true;

        Assert.Equal(PlatformStaffAccess.None, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("mallory"), CustomerTenant, "User", SecondStep()), options));
        Assert.Equal(PlatformStaffAccess.None, PlatformStaffHandler.Evaluate(Person("Ezofis", Mail("mallory"), CustomerTenant), options));
    }

    [Fact]
    public void ATwoStepClaimOnAnExternalProvidersToken_NeverCounts()
    {
        var options = People(Mail("alice"));
        options.RequireTwoFactor = true;

        Assert.Equal(PlatformStaffAccess.None, PlatformStaffHandler.Evaluate(Person("https://login.example.com/tenant/v2.0", Mail("alice"), CustomerTenant, "User", SecondStep()), options));
    }

    [Fact]
    public async Task TheHandler_ForATokenMissingTwoStep_FailsAndMarksTheRequest()
    {
        var options = People(Mail("alice"));
        options.RequireTwoFactor = true;
        var handler = new PlatformStaffHandler(Microsoft.Extensions.Options.Options.Create(options),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<PlatformStaffHandler>.Instance);
        var http = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        var requirement = new PlatformStaffRequirement();
        var context = new AuthorizationHandlerContext(new[] { requirement }, Person("Ezofis", Mail("alice"), CustomerTenant), http);

        await handler.HandleAsync(context);

        Assert.False(context.HasSucceeded);
        Assert.True(http.Items.ContainsKey(PlatformStaffHandler.TwoFactorRequiredItem));
    }

    [Fact]
    public async Task TheResultHandler_AnswersAMissingTwoStepWithAPlain403Message()
    {
        var http = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        http.Response.Body = new MemoryStream();
        http.Items[PlatformStaffHandler.TwoFactorRequiredItem] = true;
        var called = false;

        await new PlatformStaffResultHandler().HandleAsync(
            _ => { called = true; return Task.CompletedTask; },
            http,
            new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build(),
            Microsoft.AspNetCore.Authorization.Policy.PolicyAuthorizationResult.Forbid());

        Assert.False(called);
        Assert.Equal(403, http.Response.StatusCode);
        http.Response.Body.Position = 0;
        var body = await new StreamReader(http.Response.Body).ReadToEndAsync();
        Assert.Contains("two-step verification", body);
        Assert.Contains("two_factor_required", body);
    }
}
