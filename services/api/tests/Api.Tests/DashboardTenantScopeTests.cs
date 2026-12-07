using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using SaaSApp.Api.Controllers;
using SaaSApp.Api.Services;
using SaaSApp.MultiTenancy;
using SaaSApp.Repository.Application.Contracts;
using SaaSApp.Workflow.Application.Contracts;
using Xunit;

namespace SaaSApp.Api.Tests;

/// <summary>
/// The dashboard routes used to take <c>tenant_id</c> from the request, so a signed-in user of one organization could
/// read and overwrite another's saved dashboards. Every route now works on the token's organization only.
/// </summary>
public sealed class DashboardTenantScopeTests
{
    private static readonly Guid Mine = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Other = Guid.Parse("44444444-4444-4444-4444-444444444444");
    private static readonly Guid Repo = Guid.Parse("55555555-5555-5555-5555-555555555555");

    private static readonly string[] Routes =
        ["schema", "prompts", "schema/save", "schema/saved", "data", "data/save", "data/saved", "share"];

    public static TheoryData<string> AllRoutes() => new(Routes);

    [Theory]
    [MemberData(nameof(AllRoutes))]
    public async Task A_tenant_id_of_another_organization_is_refused(string route)
    {
        var f = new Fixture(headerTenant: Mine, tokenTenant: Mine);
        AssertRefused(await f.Call(route, Other));
        Assert.Empty(f.Touched);
    }

    [Theory]
    [MemberData(nameof(AllRoutes))]
    public async Task An_X_Tenant_Id_of_another_organization_is_refused(string route)
    {
        // The header decides the resolved tenant; the token still belongs to Mine.
        foreach (var requested in new Guid?[] { null, Other, Mine })
        {
            var f = new Fixture(headerTenant: Other, tokenTenant: Mine);
            AssertRefused(await f.Call(route, requested));
            Assert.Empty(f.Touched);
        }
    }

    [Theory]
    [MemberData(nameof(AllRoutes))]
    public async Task A_token_without_an_organization_is_refused(string route)
    {
        var f = new Fixture(headerTenant: Other, tokenTenant: null);
        AssertRefused(await f.Call(route, Other));
        Assert.Empty(f.Touched);
    }

    [Theory]
    [MemberData(nameof(AllRoutes))]
    public async Task The_callers_own_organization_works_with_or_without_tenant_id(string route)
    {
        foreach (var requested in new Guid?[] { null, Mine })
        {
            var f = new Fixture(headerTenant: Mine, tokenTenant: Mine);
            await f.Call(route, requested);
            Assert.NotEmpty(f.Touched);
            Assert.All(f.Touched, t => Assert.Equal(Mine, t));
        }
    }

    [Fact]
    public async Task A_share_link_uses_only_what_was_shared()
    {
        var f = new Fixture(headerTenant: Other, tokenTenant: Mine);
        f.Share = new RepositoryShareAccess(Other, Repo, null, "tok", ShareKind: "Dashboard");
        f.Controller.Request.QueryString = new QueryString("?shareToken=tok");
        var request = new DashboardDataRequest
        {
            TenantId = Mine,
            RepositoryId = Guid.NewGuid(),
            WorkflowId = Guid.NewGuid(),
            Message = "show me everything",
            DashboardJson = JsonDocument.Parse("{\"from\":\"guest\"}").RootElement.Clone()
        };

        await f.Controller.Data(request);

        var sent = Assert.IsType<DashboardDataRequest>(f.Sent);
        Assert.Equal(Other, sent.TenantId);
        Assert.Equal(Repo, sent.RepositoryId);
        Assert.Null(sent.WorkflowId);
        Assert.Null(sent.Message);
        Assert.Equal("saved", sent.DashboardJson.GetProperty("from").GetString());
    }

    [Fact]
    public async Task A_share_link_for_someone_else_is_refused()
    {
        var f = new Fixture(headerTenant: Mine, tokenTenant: Mine);
        f.Controller.Request.QueryString = new QueryString("?shareToken=tok");

        var result = await f.Controller.Data(new DashboardDataRequest { TenantId = Other, RepositoryId = Repo });

        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(result).StatusCode);
        Assert.Empty(f.Touched);
    }

    private static void AssertRefused(IActionResult result)
    {
        var refused = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status403Forbidden, refused.StatusCode);
        Assert.Contains("tenant_mismatch", JsonSerializer.Serialize(refused.Value));
    }

    private sealed class Fixture
    {
        /// <summary>Every organization the controller asked the dashboard store, agent or share service for.</summary>
        public List<Guid> Touched { get; } = [];
        public object? Sent { get; private set; }
        public RepositoryShareAccess? Share { get; set; }
        public DashboardController Controller { get; }

        public Fixture(Guid headerTenant, Guid? tokenTenant)
        {
            var snapshot = new DashboardSchemaSnapshotDto(
                Guid.NewGuid(), Mine, Repo, null, "{\"from\":\"saved\"}", "<p/>", DateTime.UtcNow, null, null);

            var schemas = Fake<IDashboardSchemaService>((method, args) =>
            {
                Touched.Add(args[0] switch
                {
                    Guid id => id,
                    SaveDashboardSchemaRequest r => r.TenantId,
                    SaveDashboardHtmlRequest r => r.TenantId,
                    _ => throw new InvalidOperationException(method)
                });
                return method switch
                {
                    "SaveAsync" => Task.FromResult(snapshot),
                    "SaveHtmlAsync" => Task.CompletedTask,
                    "GetHtmlAsync" => Task.FromResult<DashboardHtmlSnapshotDto?>(new(Mine, Repo, null, "<p/>", null)),
                    _ => Task.FromResult<DashboardSchemaSnapshotDto?>(snapshot)
                };
            });

            var agent = Fake<IDashboardPythonClient>((_, args) =>
            {
                Sent = args[0];
                Touched.Add(args[0] switch
                {
                    DashboardSchemaRequest r => r.TenantId!.Value,
                    DashboardPromptRequest r => r.TenantId!.Value,
                    _ => Guid.Empty
                });
                return Task.FromResult(new DashboardPythonProxyResult(500, "application/json", "{}"));
            });

            var shares = Fake<IRepositoryItemShareService>((method, args) =>
            {
                if (method == "ResolveShareAccessAsync")
                    return Task.FromResult(Share);
                Touched.Add((Guid)args[0]!);
                return Task.FromResult<CreateRepositoryItemShareResult>(null!);
            });

            var claims = new List<Claim> { new("sub", Guid.NewGuid().ToString()), new("email", "me@example.com") };
            if (tokenTenant is { } tid)
                claims.Add(new("tid", tid.ToString()));

            Controller = new DashboardController(
                agent,
                schemas,
                new StaticTenantProvider(headerTenant),
                shares,
                Fake<ITenantConnectionStringResolver>((_, _) => Task.FromResult<string?>("Host=unused")),
                new TenantConnectionProvider(),
                Fake<IActivityCreditCharger>((_, _) => Task.FromResult(true)))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")) }
                }
            };
        }

        public Task<IActionResult> Call(string route, Guid? tenant) => route switch
        {
            "schema" => Controller.Schema(new() { SessionId = "s", TenantId = tenant, RepositoryId = Repo }),
            "prompts" => Controller.Prompts(new() { TenantId = tenant, RepositoryId = Repo }),
            "schema/save" => Controller.SaveSchema(new()
            {
                TenantId = tenant, RepositoryId = Repo, DashboardJson = JsonDocument.Parse("{}").RootElement.Clone()
            }),
            "schema/saved" => Controller.GetSavedSchema(tenant, Repo, null),
            "data" => Controller.Data(new() { TenantId = tenant, RepositoryId = Repo }),
            "data/save" => Controller.SaveData(new() { TenantId = tenant, RepositoryId = Repo, DashboardHtml = "<p/>" }),
            "data/saved" => Controller.GetSavedData(tenant, Repo, null),
            "share" => Controller.Share(new() { TenantId = tenant, RepositoryId = Repo, Email = "guest@example.com" }),
            _ => throw new ArgumentOutOfRangeException(nameof(route))
        };
    }

    private static T Fake<T>(Func<string, object?[], object?> handler) where T : class
    {
        var proxy = DispatchProxy.Create<T, Proxy>();
        ((Proxy)(object)proxy).Handler = handler;
        return proxy;
    }

    public class Proxy : DispatchProxy
    {
        public Func<string, object?[], object?> Handler = null!;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            Handler(targetMethod!.Name, args ?? []);
    }
}
