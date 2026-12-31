using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using SaaSApp.Api.Controllers.OAuth;
using SaaSApp.Api.Filters;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Tests;

public sealed class TenantArgumentFilterTests
{
    private static readonly Guid Own = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000001");
    private static readonly Guid Other = Guid.Parse("bbbbbbbb-0000-0000-0000-000000000002");

    private sealed class Body
    {
        public Guid? TenantId { get; set; }
    }

    private static async Task<bool> Refused(
        string name, object? value, string path = "/api/x", bool signedIn = true, bool anonymousEndpoint = false,
        Type? controller = null)
    {
        var http = new DefaultHttpContext();
        http.Request.Path = path;
        if (signedIn)
            http.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("tid", Own.ToString())], "test"));
        var descriptor = controller is null
            ? new ActionDescriptor()
            : new ControllerActionDescriptor { ControllerTypeInfo = controller.GetTypeInfo() };
        descriptor.EndpointMetadata = anonymousEndpoint ? [new AllowAnonymousAttribute()] : [];
        var action = new ActionContext(http, new RouteData(), descriptor);
        var context = new ActionExecutingContext(
            action, [], new Dictionary<string, object?> { [name] = value }, new object());
        var ran = false;

        await new TenantArgumentFilter(new StaticTenantProvider(Own)).OnActionExecutionAsync(context, () =>
        {
            ran = true;
            return Task.FromResult(new ActionExecutedContext(action, [], new object()));
        });

        if (ran) return false;
        Assert.Equal(StatusCodes.Status403Forbidden, Assert.IsType<ObjectResult>(context.Result).StatusCode);
        return true;
    }

    [Fact]
    public async Task Another_organization_is_refused_as_an_argument_or_a_body_field()
    {
        Assert.True(await Refused("tenantId", Other));
        Assert.True(await Refused("tenantId", Other.ToString()));
        Assert.True(await Refused("request", new Body { TenantId = Other }));
    }

    [Fact]
    public async Task Own_organization_and_empty_values_pass()
    {
        Assert.False(await Refused("tenantId", Own));
        Assert.False(await Refused("tenantId", Guid.Empty));
        Assert.False(await Refused("tenantId", null));
        Assert.False(await Refused("request", new Body { TenantId = Own }));
        Assert.False(await Refused("request", new Body()));
        Assert.False(await Refused("draftId", Other));
    }

    [Fact]
    public async Task Staff_routes_and_signed_out_calls_are_left_alone()
    {
        Assert.False(await Refused("tenantId", Other, path: "/api/admin/tenants/x"));
        Assert.False(await Refused("tenantId", Other, signedIn: false));
        Assert.False(await Refused("tenantId", Other, anonymousEndpoint: true));
    }

    [Fact]
    public async Task The_consent_page_may_name_the_paired_workspace()
    {
        // The controller accepts only the signed-in organization or its paired App or Sandbox.
        Assert.False(await Refused("request", new Body { TenantId = Other }, controller: typeof(OAuthConsentController)));
    }
}
