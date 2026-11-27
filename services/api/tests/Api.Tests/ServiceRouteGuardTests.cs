using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class ServiceRouteGuardTests
{
    private const string G = "27c3bd05-d668-47f9-926e-5223aeef28f3";

    // Every route the agents call (ezofis_client.py, file fetcher, progress reporter), with the method used.
    public static IEnumerable<object[]> AgentCalls()
    {
        foreach (var p in new[]
        {
            "workflows/all", "Workflows/all", "workflow/all", $"workflows/{G}", $"workflow/{G}/instances",
            $"workflows/{G}/instances", $"Workflows/{G}/instances", $"workflows/{G}/instances/{G}",
            $"Workflows/{G}/instances/{G}", $"form/{G}", $"forms/{G}", "repositories", "repositories/all",
            "repository/all", "Repository/all", $"repositories/{G}", $"repositories/{G}/items",
            $"Repositories/{G}/items", $"repository/{G}/items", "Users", "users", $"Users/{G}", $"users/{G}",
            "masters/po", "masters/vendor", "masters/gl", "masters/grn", "masters/matter",
            "ap/invoices/history", "uploadAndIndex/files/by-path",
        })
            yield return new object[] { "GET", $"/api/{p}" };

        foreach (var m in new[] { "GET", "POST" })
            foreach (var p in new[]
            {
                $"connector/{G}/sap/purchase-orders/lookup", $"connector/{G}/hana/purchase-orders",
                $"connector/{G}/hana/purchase-orders/match", $"connector/{G}/quickbooks/purchase-orders/lookup",
                $"connector/{G}/sage/purchase-orders",
            })
                yield return new object[] { m, $"/api/{p}" };

        foreach (var p in new[]
        {
            "billing/credits/update", $"Workflows/{G}/start/json", $"Workflows/instances/{G}/move-next",
            $"Workflows/{G}/instances/{G}/attachments", $"repositories/{G}/items/upload",
            $"form/{G}/entry/upsert",
        })
            yield return new object[] { "POST", $"/api/{p}" };

        foreach (var m in new[] { "PATCH", "PUT", "POST" })
            foreach (var p in new[]
            {
                $"Workflows/{G}/instances/{G}/ap-agent/progress", $"workflows/{G}/instances/{G}/ap-agent/metadata",
                $"workflows/ap-agent/jobs/{G}/progress", $"Workflows/ap-agent/jobs/{G}/progress",
            })
                yield return new object[] { m, $"/api/{p}" };
    }

    [Theory]
    [MemberData(nameof(AgentCalls))]
    public void EveryRouteTheAgentsCall_IsAllowed(string method, string path)
    {
        Assert.True(ServiceRouteGuard.IsAllowed(method, path), $"{method} {path} should be allowed");
        Assert.True(ServiceRouteGuard.IsAllowed(method.ToLowerInvariant(), path.ToUpperInvariant().Replace(G.ToUpperInvariant(), G)),
            "matching ignores letter case");
        Assert.True(ServiceRouteGuard.IsAllowed(method, path + "/"), "a trailing slash is fine");
    }

    [Theory]
    // user management: the AI service only reads users
    [InlineData("POST", "/api/Users")]
    [InlineData("PUT", "/api/users/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    [InlineData("PATCH", "/api/users/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    [InlineData("DELETE", "/api/users/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    [InlineData("GET", "/api/users/me/permissions")]
    // workflow and repository changes it does not make
    [InlineData("DELETE", "/api/workflows/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    [InlineData("POST", "/api/workflows")]
    [InlineData("PUT", "/api/workflows/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    [InlineData("DELETE", "/api/repositories/27c3bd05-d668-47f9-926e-5223aeef28f3/items/27c3bd05-d668-47f9-926e-5223aeef28f3")]
    // admin, billing, tenant, auth, branding, internal
    [InlineData("GET", "/api/admin/tenants")]
    [InlineData("POST", "/api/admin/tenants/27c3bd05-d668-47f9-926e-5223aeef28f3/pilot-user")]
    [InlineData("GET", "/api/billing/credits")]
    [InlineData("POST", "/api/auth/ezofis/login")]
    [InlineData("GET", "/api/Branding")]
    [InlineData("GET", "/api/tenants")]
    [InlineData("POST", "/api/internal/service-token")]
    // wrong method on an allowed route
    [InlineData("POST", "/api/workflows/all")]
    [InlineData("DELETE", "/api/billing/credits/update")]
    [InlineData("GET", "/api/workflows/instances/27c3bd05-d668-47f9-926e-5223aeef28f3/move-next")]
    // near misses and path tricks
    [InlineData("GET", "/api/workflows/all/extra")]
    [InlineData("GET", "/api/connector/27c3bd05-d668-47f9-926e-5223aeef28f3/evil/purchase-orders")]
    [InlineData("GET", "/api/workflows/../admin/tenants")]
    [InlineData("GET", "/api//users")]
    [InlineData("GET", "/api/users%2f..%2fadmin")]
    [InlineData("GET", "/api/users\\..\\admin")]
    [InlineData("GET", "")]
    [InlineData("", "/api/users")]
    public void OtherRoutes_AreRefused(string method, string path)
    {
        Assert.False(ServiceRouteGuard.IsAllowed(method, path), $"{method} {path} should be refused");
    }
}
