using System.Text;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class ServiceRouteContractTests
{
    private static Stream Json(string text) => new MemoryStream(Encoding.UTF8.GetBytes(text));

    [Fact]
    public void TheEmbeddedContract_Loads_AndEveryRouteIsWellFormed()
    {
        var routes = ServiceRouteGuard.Routes;

        Assert.True(routes.Count >= 30, $"expected the agents' routes, found {routes.Count}");
        Assert.Equal(routes.Count, ServiceRouteGuard.Validate());
        foreach (var route in routes)
        {
            Assert.NotEmpty(route.Methods);
            Assert.DoesNotContain("..", route.Template);
            Assert.All(route.Template.Split('/'), s => Assert.True(s.Length > 0 && (s == "{id}" || !s.Contains('{'))));
        }
    }

    [Fact]
    public void LeastPrivilege_TheContractNeverGrantsWritesToUsersAdminOrBilling()
    {
        // This is the policy, written as a test so loosening it needs a deliberate, reviewed change.
        var writes = new[] { "POST", "PUT", "PATCH", "DELETE" };
        foreach (var route in ServiceRouteGuard.Routes)
        {
            var first = route.Template.Split('/')[0].ToLowerInvariant();
            var canWrite = route.Methods.Any(m => writes.Contains(m, StringComparer.OrdinalIgnoreCase));

            Assert.DoesNotContain("DELETE", route.Methods, StringComparer.OrdinalIgnoreCase);
            if (first is "users" or "admin" or "tenants" or "auth" or "internal" or "branding" or "roles" or "groups")
                Assert.False(canWrite, $"service tokens must not write to '{route.Template}'");
            if (first == "billing")
                Assert.Equal("billing/credits/update", route.Template);   // the one billing write the agents need
        }
    }

    [Fact]
    public void TheEmbeddedCopy_EqualsTheSharedSource_WhenTheSourceIsAvailable()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        FileInfo? source = null;
        while (dir is not null && source is null)
        {
            var candidate = Path.Combine(dir.FullName, "contracts", "service-routes.json");
            if (File.Exists(candidate))
                source = new FileInfo(candidate);
            dir = dir.Parent;
        }

        if (source is null)
            return;   // only the services/api folder is present; scripts/check-contracts.sh covers this in CI

        using var embedded = typeof(ServiceRouteGuard).Assembly.GetManifestResourceStream("service-routes.json")!;
        using var reader = new StreamReader(embedded);
        Assert.Equal(File.ReadAllText(source.FullName).ReplaceLineEndings(), reader.ReadToEnd().ReplaceLineEndings());
    }

    [Fact]
    public void Parse_AcceptsAMinimalContract_AndMatchesPlaceholdersToOneSegment()
    {
        var routes = ServiceRouteGuard.Parse(Json("""{"routes":[{"methods":["get"],"path":"a/{id}/b"}]}"""));

        var route = Assert.Single(routes);
        Assert.Equal(new[] { "GET" }, route.Methods);
        Assert.Equal("a/{id}/b", route.Template);
    }

    [Fact]
    public void UserOnlyRoutes_AreNotGrantedToServiceTokens()
    {
        // create_user runs as the signed-in user (pass-through). A service token must not be able to do it.
        Assert.False(ServiceRouteGuard.IsAllowed("POST", "/api/users"));
        Assert.False(ServiceRouteGuard.IsAllowed("POST", "/api/Users"));
    }

    [Theory]
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a"}],"user_only_routes":[{"methods":["GET"],"path":"A"}]}""")]   // same route in both lists
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a"}],"user_only_routes":{}}""")]                              // not an array
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a"}],"user_only_routes":[{"methods":["GET"],"path":"/bad"}]}""")]
    public void Parse_RejectsABrokenOrOverlappingUserOnlyList(string json)
    {
        Assert.Throws<InvalidOperationException>(() => ServiceRouteGuard.Parse(Json(json)));
    }

    [Fact]
    public void Parse_AllowsUserOnlyRoutesThatDoNotOverlap()
    {
        var routes = ServiceRouteGuard.Parse(Json(
            """{"routes":[{"methods":["GET"],"path":"users"}],"user_only_routes":[{"methods":["POST"],"path":"users"}]}"""));

        Assert.Single(routes);
    }

    [Theory]
    [InlineData("""{}""")]
    [InlineData("""{"routes":[]}""")]
    [InlineData("""{"routes":[{"methods":["GET"]}]}""")]                                        // no path
    [InlineData("""{"routes":[{"methods":["GET"],"path":"/users"}]}""")]                      // leading slash
    [InlineData("""{"routes":[{"methods":["GET"],"path":"users/"}]}""")]                      // trailing slash
    [InlineData("""{"routes":[{"methods":["GET"],"path":"users//x"}]}""")]
    [InlineData("""{"routes":[{"methods":["GET"],"path":"users?"}]}""")]                      // regex leftovers
    [InlineData("""{"routes":[{"methods":["GET"],"path":"(a|b)/x"}]}""")]
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a/x{id}"}]}""")]                     // placeholder inside a segment
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a/{name}"}]}""")]                    // only {id}
    [InlineData("""{"routes":[{"methods":[],"path":"a"}]}""")]                                 // no methods
    [InlineData("""{"routes":[{"methods":["FETCH"],"path":"a"}]}""")]                         // unknown method
    [InlineData("""{"routes":[{"methods":["GET"],"path":"a"},{"methods":["get"],"path":"A"}]}""")]  // duplicate
    public void Parse_RejectsABrokenContract(string json)
    {
        Assert.Throws<InvalidOperationException>(() => ServiceRouteGuard.Parse(Json(json)));
    }
}
